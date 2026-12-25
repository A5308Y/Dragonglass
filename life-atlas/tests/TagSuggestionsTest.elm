module TagSuggestionsTest exposing (suite)

import Atlas.Day as Day exposing (Day)
import Atlas.TagCues exposing (Cue)
import Atlas.TagSuggestions as TagSuggestions exposing (Suggestion)
import Atlas.Tags as Tags exposing (Span, Tag)
import Dict
import Expect
import Helpers exposing (day)
import Test exposing (Test, describe, test)


{-| A Friday.
-}
friday : Day
friday =
    day "2026-10-30"


span : String -> Span
span input =
    Tags.parseSpan (Tags.clockFromMinutes 0) input
        |> Result.withDefault { start = Nothing, end = Nothing }


{-| A tag `back` days before the Friday.
-}
tagged : String -> Int -> String -> Tag
tagged tagType back time =
    { id = tagType ++ String.fromInt back
    , tagType = tagType
    , day = Day.add (negate back) friday
    , span = span time
    , note = ""
    , updatedAt = back
    , deleted = False
    }


types : List Tag -> List String
types tags =
    suggest [] tags |> List.map .tagType


{-| Cues by how many days before the Friday they were.
-}
suggest : List ( Int, List Cue ) -> List Tag -> List Suggestion
suggest cues tags =
    TagSuggestions.suggest
        { checkInTag = "nothing notable"
        , day = friday
        , tags = tags
        , cues = cues |> List.map (Tuple.mapFirst (\back -> Day.toInt friday - back)) |> Dict.fromList
        }


{-| An event with this title, as `Atlas.TagCues` gives it.
-}
event : String -> String -> Cue
event title time =
    { key = "event " ++ title, label = "“" ++ title ++ "” in your calendar", names = [ title ], span = span time }


word : String -> String -> Cue
word name time =
    { key = "word " ++ name, label = "“" ++ name ++ "” in your calendar", names = [], span = span time }


suite : Test
suite =
    describe "Atlas.TagSuggestions"
        [ test "suggests what usually happens on that weekday, at its usual time" <|
            \_ ->
                suggest [] [ tagged "alcohol" 7 "19-22", tagged "alcohol" 14 "19-22", tagged "alcohol" 21 "20:00" ]
                    |> Expect.equal
                        [ { tagType = "alcohol", span = span "19-22", reason = "on 3 of the last 8 Fridays" } ]
        , test "suggests what happened often lately" <|
            \_ ->
                suggest [] [ tagged "caffeine" 1 "15:00", tagged "caffeine" 2 "15:00", tagged "caffeine" 5 "" ]
                    |> List.map .reason
                    |> Expect.equal [ "on 3 of the last 28 days" ]
        , test "leaves out rare tags, old ones and later ones" <|
            \_ ->
                types [ tagged "sauna" 3 "", tagged "sauna" 10 "", tagged "travel" 63 "", tagged "travel" 70 "", tagged "travel" 77 "", tagged "late meal" -1 "", tagged "late meal" -2 "", tagged "late meal" -3 "" ]
                    |> Expect.equal []
        , test "leaves out what the day already has and the check-in tag" <|
            \_ ->
                types [ tagged "alcohol" 0 "", tagged "alcohol" 7 "", tagged "alcohol" 14 "", tagged "nothing notable" 7 "", tagged "nothing notable" 14 "" ]
                    |> Expect.equal []
        , test "puts the weekday's habits first" <|
            \_ ->
                types
                    [ tagged "caffeine" 1 ""
                    , tagged "caffeine" 2 ""
                    , tagged "caffeine" 3 ""
                    , tagged "caffeine" 4 ""
                    , tagged "alcohol" 7 ""
                    , tagged "alcohol" 14 ""
                    ]
                    |> Expect.equal [ "alcohol", "caffeine" ]
        , test "ignores deleted tags" <|
            \_ ->
                types (List.map (\t -> { t | deleted = True }) [ tagged "alcohol" 7 "", tagged "alcohol" 14 "" ])
                    |> Expect.equal []
        , test "suggests a rare tag that an event names, at the event's time and before habits" <|
            \_ ->
                suggest [ ( 0, [ event "Sauna with Tom" "18:00-20:00" ] ) ]
                    [ tagged "sauna" 100 "", tagged "caffeine" 1 "", tagged "caffeine" 2 "", tagged "caffeine" 3 "" ]
                    |> List.map (\s -> ( s.tagType, Tags.formatSpan s.span, s.reason ))
                    |> Expect.equal
                        [ ( "sauna", "18:00–20:00", "“Sauna with Tom” in your calendar" )
                        , ( "caffeine", "all day", "on 3 of the last 28 days" )
                        ]
        , test "learns what days with the same cue were tagged with, at the tag's usual time" <|
            \_ ->
                suggest (dinners [ 0, 30, 41, 52, 63 ])
                    (tagged "alcohol" 30 "20-23" :: tagged "alcohol" 41 "20-23" :: tagged "alcohol" 52 "20-23" :: tagged "late meal" 63 "" :: quiet)
                    |> Expect.equal
                        [ { tagType = "alcohol", span = span "20-23", reason = "“dinner” in your calendar, tagged 3 of 4 times" } ]
        , test "takes the cue's time when the tag used to follow it" <|
            \_ ->
                suggest (( 0, [ word "dinner" "17-19" ] ) :: dinners [ 30, 41, 52 ])
                    (tagged "alcohol" 30 "19-22" :: tagged "alcohol" 41 "19:15-22" :: tagged "alcohol" 52 "19-22" :: quiet)
                    |> List.map .span
                    |> Expect.equal [ span "17-19" ]
        , test "doesn't learn from two days, or from a tag that is as common on other days" <|
            \_ ->
                ( suggest (dinners [ 0, 30, 41 ]) (tagged "alcohol" 30 "" :: tagged "alcohol" 41 "" :: quiet)
                , suggest (dinners [ 0, 30, 41, 52 ]) (List.map (\back -> tagged "alcohol" back "") [ 30, 36, 41, 47, 52, 58 ])
                )
                    |> Expect.equal ( [], [] )
        , test "suggests a tag once, for its best reason" <|
            \_ ->
                suggest [ ( 0, [ event "Tennis" "18-19" ] ) ] [ tagged "tennis" 7 "17-18", tagged "tennis" 14 "17-18" ]
                    |> List.map .reason
                    |> Expect.equal [ "“Tennis” in your calendar" ]
        ]


dinners : List Int -> List ( Int, List Cue )
dinners =
    List.map (\back -> ( back, [ word "dinner" "19-22" ] ))


{-| Reviewed days without a dinner, too long ago to count as a habit.
-}
quiet : List Tag
quiet =
    List.map (\back -> tagged "nothing notable" back "") [ 33, 38, 44, 57 ]
