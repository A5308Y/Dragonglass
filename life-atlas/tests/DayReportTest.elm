module DayReportTest exposing (suite)

import Atlas.Day as Day
import Atlas.DayReport as DayReport
import Atlas.Summary exposing (NightMetrics)
import Dict exposing (Dict)
import Expect exposing (Expectation)
import Helpers exposing (day)
import Json.Decode as D
import Json.Encode as E
import Test exposing (Test, describe, test)


{-| The host's payload, in Berlin's winter (UTC+1), with today the 22nd of December 2026.
-}
type alias World =
    { actions : List E.Value, sittings : List E.Value, checkIns : List E.Value, moods : List E.Value, usage : List String }


nothing : World
nothing =
    { actions = [], sittings = [], checkIns = [], moods = [], usage = [] }


payload : World -> E.Value
payload world =
    E.object
        [ ( "today", E.string "2026-12-22" )
        , ( "generated", E.string "2026-12-22 14:00" )
        , ( "minDays", E.int 2 )
        , ( "zone", E.list identity [ E.object [ ( "start", E.int 0 ), ( "offset", E.int 60 ) ] ] )
        , ( "actions", E.list identity world.actions )
        , ( "sittings", store "sessions" world.sittings )
        , ( "checkIns", store "entries" world.checkIns )
        , ( "moods", E.list identity world.moods )
        , ( "usage", E.list E.string world.usage )
        ]


store : String -> List E.Value -> E.Value
store field entries =
    E.string (E.encode 0 (E.object [ ( field, E.list identity entries ) ]))


action : String -> String -> String -> Maybe String -> List ( String, E.Value ) -> E.Value
action id status created completed extra =
    E.object
        ([ ( "id", E.string id )
         , ( "path", E.string ("GTD/Actions/" ++ id ++ ".md") )
         , ( "status", E.string status )
         , ( "created", E.string created )
         , ( "completed", Maybe.map E.string completed |> Maybe.withDefault E.null )
         ]
            ++ extra
        )


sitting : String -> Int -> String -> E.Value
sitting at minutes outcome =
    E.object
        [ ( "startedAt", E.string at )
        , ( "endedAt", E.string at )
        , ( "focusedSeconds", E.int (minutes * 60) )
        , ( "outcome", E.string outcome )
        ]


checkIn : String -> Int -> List ( String, E.Value ) -> E.Value
checkIn at energy extra =
    E.object
        ([ ( "at", E.string at )
         , ( "energy", E.int energy )
         , ( "tiredness", E.int 3 )
         , ( "mood", E.int 3 )
         , ( "stress", E.int 3 )
         ]
            ++ extra
        )


{-| A mood check-in at 10:00 local time on a day of December 2026.
-}
moodOn : Int -> Int -> String -> E.Value
moodOn dayOfMonth mood text =
    feltOn dayOfMonth mood text [ ( "feelings", E.list E.string [ "secret word" ] ) ]


{-| The same with feelings from the star.
-}
starOn : Int -> Int -> List ( String, Int ) -> E.Value
starOn dayOfMonth mood feelings =
    feltOn dayOfMonth mood "" [ ( "feelings", E.list (Tuple.first >> E.string) feelings ), ( "strengths", E.object (List.map (Tuple.mapSecond E.int) feelings) ) ]


feltOn : Int -> Int -> String -> List ( String, E.Value ) -> E.Value
feltOn dayOfMonth mood text feelings =
    let
        time =
            1796083200000 + ((dayOfMonth - 1) * 24 + 9) * 3600000
    in
    E.object
        ([ ( "id", E.string (String.fromInt time) )
         , ( "at", E.int time )
         , ( "mood", E.int mood )
         , ( "note", E.string text )
         , ( "updatedAt", E.int time )
         , ( "deleted", E.bool False )
         ]
            ++ feelings
        )


pick : String -> String -> E.Value
pick bucket at =
    E.object [ ( "bucket", E.string bucket ), ( "ref", E.string "A1" ), ( "title", E.string "Secret title" ), ( "at", E.string at ) ]


night : Int -> NightMetrics
night score =
    { sleepScore = Just score
    , readiness = Nothing
    , hrv = Nothing
    , lowestHr = Nothing
    , averageHr = Nothing
    , totalSleep = Nothing
    , deepSleep = Nothing
    , remSleep = Nothing
    , latency = Nothing
    , efficiency = Nothing
    }


nights : List ( String, Int ) -> Dict Int NightMetrics
nights =
    List.map (\( d, score ) -> ( Day.toInt (day d), night score )) >> Dict.fromList


note : Dict Int NightMetrics -> World -> String
note known world =
    with DayReport.render known world


with : (Dict Int NightMetrics -> DayReport.Input -> String) -> Dict Int NightMetrics -> World -> String
with report known world =
    case D.decodeValue DayReport.inputDecoder (payload world) of
        Ok input ->
            report known input

        Err err ->
            D.errorToString err


has : String -> String -> Expectation
has line text =
    if String.contains line text then
        Expect.pass

    else
        Expect.fail ("Expected\n\n    " ++ line ++ "\n\nin\n\n" ++ text)


hasNot : String -> String -> Expectation
hasNot part text =
    if String.contains part text then
        Expect.fail ("Didn't expect\n\n    " ++ part ++ "\n\nin\n\n" ++ text)

    else
        Expect.pass


suite : Test
suite =
    describe "Atlas.DayReport"
        [ test "says what is missing when there is nothing yet" <|
            \_ ->
                note Dict.empty nothing
                    |> Expect.all
                        [ has "Nothing yet. This needs a few more weeks of data."
                        , has "No finished Actions or Sittings yet."
                        , has "No nights to compare with yet."
                        , has "No check-ins yet."
                        , has "usage log has no entries yet"
                        ]
        , describe "times"
            [ test "counts in local time, with the hours before 4:00 to the evening before" <|
                \_ ->
                    note Dict.empty
                        { nothing
                            | actions =
                                [ -- 9:30 on Monday, and 1:00 on Tuesday, which is Monday night.
                                  action "A1" "done" "2026-12-14" (Just "2026-12-14T08:30:00.000Z") []
                                , action "A2" "done" "2026-12-14" (Just "2026-12-15T00:00:00.000Z") []
                                ]
                        }
                        |> Expect.all
                            [ has "| 9:00–12:00 | 1 (50%) |"
                            , has "| 22:00–4:00 | 1 (50%) |"

                            -- Two Mondays, the 14th and the 21st; nothing was done on the second.
                            , has "| Monday | 1.0 |"
                            , has "| Tuesday | 0.0 |"
                            ]
            , test "leaves today out, and Actions that were cancelled" <|
                \_ ->
                    note Dict.empty
                        { nothing
                            | actions =
                                [ action "A1" "done" "2026-12-14" (Just "2026-12-22T08:30:00.000Z") []
                                , action "A2" "cancelled" "2026-12-14" (Just "2026-12-15T09:00:00.000Z") []
                                ]
                        }
                        |> has "No finished Actions or Sittings yet."
            , test "shows how often Sittings reach their goal" <|
                \_ ->
                    note Dict.empty
                        { nothing
                            | sittings =
                                [ sitting "2026-12-21T08:00:00.000Z" 25 "achieved"
                                , sitting "2026-12-21T09:00:00.000Z" 35 "missed"
                                ]
                        }
                        |> Expect.all [ has "| 9:00–12:00 | 0 (–) | 2 | 50% of 2 |", has "| Monday | – | 1 h 00 min | 50% of 2 |" ]
            ]
        , describe "nights"
            [ test "sets the day after the poorer nights against the day after the better ones" <|
                \_ ->
                    note (nights [ ( "2026-12-18", 60 ), ( "2026-12-19", 80 ), ( "2026-12-20", 62 ), ( "2026-12-21", 82 ) ])
                        { nothing
                            | actions =
                                List.map (\( id, at ) -> action id "done" "2026-12-18" (Just (at ++ "T10:00:00.000Z")) [])
                                    [ ( "A1", "2026-12-18" ), ( "A2", "2026-12-19" ), ( "A3", "2026-12-19" ), ( "A4", "2026-12-19" ), ( "A5", "2026-12-21" ), ( "A6", "2026-12-21" ), ( "A7", "2026-12-21" ) ]
                        }
                        |> Expect.all
                            [ has "**By sleep score (your median: 71)**"
                            , has "| Actions done | 0.5 (n=2) | 3.0 (n=2) | **-2.5** |"
                            , has "- The day after a night with a sleep score below your median: Actions done **-2.5** on average."
                            ]
            , test "takes how someone felt from filled-in check-ins, not from quick looks" <|
                \_ ->
                    note (nights [ ( "2026-12-20", 60 ), ( "2026-12-21", 80 ) ])
                        { nothing
                            | checkIns =
                                [ checkIn "2026-12-20T09:00:00.000Z" 2 []
                                , checkIn "2026-12-20T10:00:00.000Z" 5 [ ( "quick", E.bool True ) ]
                                , checkIn "2026-12-21T09:00:00.000Z" 4 []
                                ]
                        }
                        |> has "| Energy (1–5) ⚠︎ | 2.0 (n=1) | 4.0 (n=1) | -2.0 |"
            , test "takes moods from mood check-ins too, by night, time and weekday" <|
                \_ ->
                    note (nights [ ( "2026-12-20", 60 ), ( "2026-12-21", 80 ) ])
                        { nothing
                            | actions = [ action "A1" "done" "2026-12-14" (Just "2026-12-14T08:30:00.000Z") [] ]
                            , checkIns = [ checkIn "2026-12-20T09:00:00.000Z" 2 [] ]
                            , moods = [ moodOn 20 1 "", moodOn 21 5 "" ]
                        }
                        |> Expect.all
                            [ has "| Mood (1–5) ⚠︎ | 2.0 (n=1) | 5.0 (n=1) | -3.0 |"
                            , has "| 9:00–12:00 | 1 (100%) | 0 | – | 2.0 (n=1) | 3.0 (n=3) |"
                            , has "| – | 5.0 (n=1) |"
                            , has "| Secret word | 2 | – | 3.0 (n=2) |"
                            , has "3 check-ins and 2 nights"
                            ]
            , test "reads the feelings and the scales that were said from the one check-in too" <|
                \_ ->
                    note (nights [ ( "2026-12-20", 60 ), ( "2026-12-21", 80 ) ])
                        { nothing
                            | checkIns =
                                [ checkIn "2026-12-20T09:00:00.000Z"
                                    2
                                    [ ( "moment", E.bool True )
                                    , ( "unsaid", E.list E.string [ "energy", "mood" ] )
                                    , ( "feelings", E.list E.string [ "angst" ] )
                                    , ( "strengths", E.object [ ( "angst", E.int 8 ) ] )
                                    ]
                                ]
                            , moods = [ starOn 21 4 [ ( "angst", 2 ) ] ]
                        }
                        |> Expect.all
                            [ has "| Angst | 2 | 5.0 (n=2) | 4.0 (n=1) |"
                            , has "| Angst ⚠︎ | 8.0 (n=1) | 2.0 (n=1) | +6.0 |"
                            , has "| Energy (1–5) ⚠︎ | – | – |"
                            , has "2 check-ins and 2 nights"
                            , hasNot "led to a pick"
                            ]
            , test "says when the star's feelings come up, counting those not marked as 0" <|
                \_ ->
                    note (nights [ ( "2026-12-20", 60 ), ( "2026-12-21", 80 ) ])
                        { nothing | moods = [ moodOn 19 3 "", starOn 20 2 [ ( "angst", 8 ), ( "ärger", 3 ) ], starOn 21 4 [ ( "angst", 2 ) ] ] }
                        |> Expect.all
                            [ has "| Angst | 2 | 5.0 (n=2) | 3.0 (n=2) |"
                            , has "| Feeling | 9:00–12:00 (2) |"
                            , has "| Ärger | 50% |"
                            , has "| Angst ⚠︎ | 8.0 (n=1) | 2.0 (n=1) | +6.0 |"
                            , has "| Ärger ⚠︎ | 3.0 (n=1) | 0.0 (n=1) | +3.0 |"
                            ]
            ]
        , describe "Actions"
            [ test "says how many of those old enough were done within two weeks" <|
                \_ ->
                    note Dict.empty
                        { nothing
                            | actions =
                                [ action "A1" "done" "2026-11-01" (Just "2026-11-15T09:00:00.000Z") [ ( "estimate", E.int 15 ) ]
                                , action "A2" "done" "2026-11-01" (Just "2026-11-16T09:00:00.000Z") [ ( "estimate", E.int 15 ) ]
                                , action "A3" "next" "2026-11-01" Nothing []
                                , action "A4" "next" "2026-12-20" Nothing []
                                , action "A5" "waiting" "2026-11-01" Nothing []
                                ]
                        }
                        |> Expect.all
                            [ has "| Up to 15 min | 2 | 50% | 2 | 0 | 0 |"
                            , has "| No estimate ⚠︎ | 1 | 0% | 0 | 0 | 1 |"
                            , has "- [[GTD/Actions/A3|A3]], since 01.11.2026 (7 weeks)"
                            , hasNot "[[GTD/Actions/A4"
                            ]
            , test "skips a note that doesn't read instead of failing" <|
                \_ ->
                    note Dict.empty { nothing | actions = [ E.object [ ( "id", E.null ), ( "path", E.string "x.md" ) ], action "A3" "next" "2026-11-01" Nothing [ ( "estimate", E.string "?" ) ] ] }
                        |> has "| No estimate ⚠︎ | 1 |"
            ]
        , test "counts what was picked, set aside and finished, and what kept someone away" <|
            \_ ->
                note Dict.empty
                    { nothing
                        | checkIns =
                            [ checkIn "2026-12-20T09:00:00.000Z"
                                3
                                [ ( "chosen", pick "actions" "2026-12-20T09:01:00.000Z" )
                                , ( "finished", E.list identity [ pick "actions" "2026-12-20T09:01:00.000Z" ] )
                                , ( "dismissed", E.list identity [ E.object [ ( "bucket", E.string "body" ) ] ] )
                                , ( "away", E.list E.string [ "options" ] )
                                ]
                            , checkIn "2026-12-21T09:00:00.000Z" 3 [ ( "deleted", E.bool True ) ]
                            ]
                    }
                    |> Expect.all
                        [ has "Of 1 check-in, 1 led to a pick, and 1 Action got finished right there."
                        , has "| An Action | 1 | 0 |"
                        , has "| Food, a walk or a break | 0 | 1 |"
                        , has "- Too many options: 1×"
                        ]
        , describe "views"
            [ test "counts visits that led to something, a short look elsewhere not ending one" <|
                \_ ->
                    note Dict.empty
                        { nothing
                            | usage =
                                [ """{"at":"2026-12-21 09:00","kind":"visit","view":"inbox","seconds":120}
{"at":"2026-12-21 09:05","kind":"visit","view":"inbox","seconds":60}
{"at":"2026-12-21 09:05","kind":"change","entity":"action","id":"A1","change":"created","to":"next","view":"inbox"}
{"at":"2026-12-21 12:00","kind":"visit","view":"inbox","seconds":60}
{"at":"2026-12-21 12:00","kind":"change","entity":"action","id":"A2","change":"created","view":null}
not a line
""" ]
                        }
                        |> has "| Inbox | 2 | 4 min | 50% | 1 |"
            , test "counts a pick for What to do next?, and tells nothing about Feeds" <|
                \_ ->
                    note Dict.empty
                        { nothing
                            | actions = [ action "A1" "done" "2026-12-21" (Just "2026-12-21T10:00:00.000Z") [] ]
                            , checkIns = [ checkIn "2026-12-21T08:00:00.000Z" 3 [ ( "chosen", pick "body" "2026-12-21T08:01:00.000Z" ) ] ]
                            , usage =
                                [ """{"at":"2026-12-21 09:00","kind":"visit","view":"next-move","seconds":90}
{"at":"2026-12-21 11:00","kind":"visit","view":"feeds","seconds":60}
{"at":"2026-12-21 11:00","kind":"change","entity":"action","id":"A1","change":"created","to":"next","view":"feeds"}""" ]
                        }
                        |> Expect.all
                            [ has "| What to do next? ⚠︎ | 1 | 2 min | 100% | 0 |"
                            , has "| Feeds ⚠︎ | 1 | 1 min | – | 1 |"
                            , has "1 thing taken over from Feeds: 1 done, 0 open"
                            ]
            ]
        , test "the numbers alone name no title, context, mode, note or day" <|
            \_ ->
                with DayReport.summary
                    Dict.empty
                    { nothing
                        | actions =
                            [ action "Secret title" "next" "2026-11-01" Nothing [ ( "context", E.string "Secret place" ), ( "mode", E.string "Secret mode" ) ]
                            , action "Secret title" "done" "2026-11-01" (Just "2026-11-02T10:00:00.000Z") []
                            ]
                        , checkIns = [ checkIn "2026-12-21T08:00:00.000Z" 3 [ ( "note", E.string "Secret note" ), ( "chosen", pick "Secret list" "2026-12-21T08:01:00.000Z" ) ] ]
                        , moods = [ moodOn 21 4 "Secret mood note", starOn 20 4 [ ( "angst", 5 ) ] ]
                    }
                    |> Expect.all [ hasNot "Secret", hasNot "secret", hasNot "Angst", hasNot "2026", has "| No estimate | 2 | 50% | 1 | 0 | 1 |", has "| From your lists | 1 | 0 |" ]
        ]
