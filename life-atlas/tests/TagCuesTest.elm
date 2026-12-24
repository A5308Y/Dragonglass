module TagCuesTest exposing (suite)

import Atlas.Calendar as Calendar
import Atlas.CheckIns as CheckIns
import Atlas.Day as Day exposing (Day)
import Atlas.Sessions as Sessions exposing (Session)
import Atlas.TagCues as TagCues exposing (Cue)
import Atlas.Tags as Tags
import Atlas.Zone as Zone exposing (Zone)
import Dict
import Expect
import Helpers exposing (day)
import Json.Decode as D
import Json.Encode as E
import Test exposing (Test, describe, test)


friday : Day
friday =
    day "2026-10-30"


{-| An hour ahead of UTC, so local times and days differ from it.
-}
zone : Zone
zone =
    Zone.fromEras [ { start = 0, offset = 60 } ]


at : Day -> Int -> Int
at d hour =
    Zone.fromLocal zone d (hour * 60)


timed : String -> Day -> Int -> Int -> Calendar.Event
timed title d from to =
    { calendarId = "me", calendar = "Me", id = title, title = title, when = Calendar.Timed { start = at d from, end = at d to } }


tennis : Bool -> Session
tennis brisk =
    { kind = Sessions.Workout, name = "Tennis", detail = "", day = friday, start = at friday 18, end = at friday 19, endClock = Nothing, brisk = brisk }


type alias Given =
    { events : List Calendar.Event, sessions : List Session, checkIns : Maybe CheckIns.Input }


nothing : Given
nothing =
    { events = [], sessions = [], checkIns = Nothing }


{-| The cues of the Friday, at 20:00 that day.
-}
cues : Given -> List Cue
cues given =
    TagCues.find { start = Day.add -7 friday, end = friday }
        { events = given.events, sessions = given.sessions, checkIns = given.checkIns, zone = zone, now = at friday 20 }
        |> Dict.get (Day.toInt friday)
        |> Maybe.withDefault []


keys : Given -> List String
keys =
    cues >> List.map .key


suite : Test
suite =
    describe "Atlas.TagCues"
        [ test "an event gives its title and its telling words, at its local time" <|
            \_ ->
                cues { nothing | events = [ timed "Dinner with Jörg" friday 0 2 ] }
                    |> List.map (\c -> ( c.key, Tags.formatSpan c.span ))
                    |> Expect.equal
                        [ ( "event dinner with jörg", "00:00–02:00" )
                        , ( "word dinner", "00:00–02:00" )
                        , ( "word jörg", "00:00–02:00" )
                        ]
        , test "leaves out events that haven't started" <|
            \_ ->
                keys { nothing | events = [ timed "Sauna" friday 19 22, timed "Cinema" friday 21 23 ] }
                    |> Expect.equal [ "event sauna" ]
        , test "an all-day event counts on each of its days" <|
            \_ ->
                keys { nothing | events = [ { calendarId = "me", calendar = "Me", id = "1", title = "Trip", when = Calendar.AllDay { first = Day.add -1 friday, last = Day.add 2 friday } } ] }
                    |> Expect.equal [ "event trip" ]
        , test "only a moderate or hard workout counts as a workout" <|
            \_ ->
                ( keys { nothing | sessions = [ tennis True ] }, keys { nothing | sessions = [ tennis False ] } )
                    |> Expect.equal ( [ "session tennis", "workout" ], [ "session tennis" ] )
        , test "a mood check-in gives its words and a low mood" <|
            \_ ->
                keys
                    { nothing
                        | checkIns =
                            Just
                                { checkIns = []
                                , moods = [ { id = "1", time = at friday 12, mood = 2, feelings = [ { name = "tired", strength = Nothing }, { name = "gleichgültigkeit", strength = Nothing } ], note = "", updatedAt = 1, deleted = False } ]
                                , zone = zone
                                }
                    }
                    |> Expect.equal [ "felt tired", "felt low" ]
        , test "names whole words only" <|
            \_ ->
                cues { nothing | events = [ timed "Late meal, then sauna" friday 18 19 ] }
                    |> List.take 1
                    |> List.concatMap (\cue -> List.map (\tag -> TagCues.mentions tag cue) [ "sauna", "late meal", "meal", "una", "late sauna", "" ])
                    |> Expect.equal [ True, True, True, False, False, False ]
        , test "survives the trip to the dialog" <|
            \_ ->
                let
                    byDay =
                        TagCues.find { start = friday, end = friday }
                            { events = [ timed "Dinner with Sam" friday 18 20 ], sessions = [ tennis True ], checkIns = Nothing, zone = zone, now = at friday 20 }
                in
                D.decodeString TagCues.decoder (E.encode 0 (TagCues.encode byDay))
                    |> Expect.equal (Ok byDay)
        ]
