module StoreTest exposing (suite)

import Expect
import Helpers exposing (day, month)
import Json.Decode as D
import Json.Encode as E
import Atlas.Day as Day
import Atlas.Store as Store exposing (Collection(..))
import Test exposing (Test, describe, test)


window : Day.Range
window =
    { start = day "2026-09-24", end = day "2026-10-01" }


sleep : String -> String -> Int -> E.Value
sleep id d score =
    E.object [ ( "id", E.string id ), ( "day", E.string d ), ( "score", E.int score ) ]


hr : String -> Int -> E.Value
hr timestamp bpm =
    E.object [ ( "timestamp", E.string timestamp ), ( "bpm", E.int bpm ), ( "source", E.string "awake" ) ]


{-| Records as compact JSON, for readable comparisons.
-}
show : Collection -> Store.MonthFile -> List String
show collection file =
    Store.records collection file |> List.map (E.encode 0)


suite : Test
suite =
    describe "Atlas.Store"
        [ describe "applyWindow"
            [ test "adds fetched records of the file's month, sorted by day" <|
                \_ ->
                    Store.empty (month "2026-09")
                        |> Store.applyWindow DailySleep window [ sleep "b" "2026-09-30" 80, sleep "a" "2026-09-25" 80, sleep "c" "2026-10-01" 80 ]
                        |> show DailySleep
                        |> Expect.equal [ E.encode 0 (sleep "a" "2026-09-25" 80), E.encode 0 (sleep "b" "2026-09-30" 80) ]
            , test "replaces revised records and drops ones Oura no longer returns" <|
                \_ ->
                    Store.empty (month "2026-09")
                        |> Store.applyWindow Sleep window [ sleep "night" "2026-09-28" 70, sleep "nap" "2026-09-28" 10 ]
                        |> Store.applyWindow Sleep window [ sleep "night" "2026-09-28" 75 ]
                        |> show Sleep
                        |> Expect.equal [ E.encode 0 (sleep "night" "2026-09-28" 75) ]
            , test "keeps cached records outside the window" <|
                \_ ->
                    Store.empty (month "2026-09")
                        |> Store.applyWindow DailySleep { start = day "2026-09-01", end = day "2026-09-30" } [ sleep "old" "2026-09-10" 80, sleep "recent" "2026-09-26" 80 ]
                        |> Store.applyWindow DailySleep window []
                        |> show DailySleep
                        |> Expect.equal [ E.encode 0 (sleep "old" "2026-09-10" 80) ]
            , test "keys heart rate by timestamp and files it by UTC date" <|
                \_ ->
                    Store.empty (month "2026-09")
                        |> Store.applyWindow HeartRate
                            window
                            [ hr "2026-09-30T23:55:00+00:00" 52
                            , hr "2026-09-30T08:00:00+00:00" 60
                            , hr "2026-09-30T08:00:00+00:00" 61
                            , hr "2026-10-01T00:00:00+00:00" 50
                            ]
                        |> show HeartRate
                        |> Expect.equal [ E.encode 0 (hr "2026-09-30T08:00:00+00:00" 61), E.encode 0 (hr "2026-09-30T23:55:00+00:00" 52) ]
            , test "ignores records without a key or day" <|
                \_ ->
                    Store.empty (month "2026-09")
                        |> Store.applyWindow DailySleep window [ E.object [ ( "day", E.string "2026-09-25" ) ], E.object [ ( "id", E.string "x" ) ] ]
                        |> show DailySleep
                        |> Expect.equal []
            ]
        , describe "serialize / parse"
            [ test "writes one record per line in a fixed collection order" <|
                \_ ->
                    Store.empty (month "2026-09")
                        |> Store.applyWindow HeartRate window [ hr "2026-09-30T08:00:00+00:00" 61 ]
                        |> Store.applyWindow DailySleep window [ sleep "a" "2026-09-25" 80, sleep "b" "2026-09-26" 80 ]
                        |> Store.serialize
                        |> Expect.equal
                            (String.join "\n"
                                [ "{"
                                , "  \"schema\": 1,"
                                , "  \"month\": \"2026-09\","
                                , "  \"collections\": {"
                                , "    \"daily_sleep\": ["
                                , "      {\"id\":\"a\",\"day\":\"2026-09-25\",\"score\":80},"
                                , "      {\"id\":\"b\",\"day\":\"2026-09-26\",\"score\":80}"
                                , "    ],"
                                , "    \"heartrate\": ["
                                , "      {\"timestamp\":\"2026-09-30T08:00:00+00:00\",\"bpm\":61,\"source\":\"awake\"}"
                                , "    ]"
                                , "  }"
                                , "}"
                                , ""
                                ]
                            )
            , test "round-trips" <|
                \_ ->
                    let
                        file =
                            Store.empty (month "2026-09")
                                |> Store.applyWindow DailySleep window [ sleep "a" "2026-09-25" 80 ]
                                |> Store.applyWindow HeartRate window [ hr "2026-09-30T08:00:00+00:00" 61 ]

                        text =
                            Store.serialize file
                    in
                    Store.parse (month "2026-09") text |> Result.map Store.serialize |> Expect.equal (Ok text)
            , test "serializes an empty month as valid JSON" <|
                \_ ->
                    Store.serialize (Store.empty (month "2026-10"))
                        |> D.decodeString (D.field "collections" (D.keyValuePairs D.value))
                        |> Expect.equal (Ok [])
            , test "rejects files it doesn't recognise instead of overwriting them" <|
                \_ ->
                    [ Store.parse (month "2026-09") "{\"something\":\"else\"}", Store.parse (month "2026-09") "not json" ]
                        |> List.map (Result.toMaybe >> Maybe.map Store.serialize)
                        |> Expect.equal [ Nothing, Nothing ]
            ]
        ]
