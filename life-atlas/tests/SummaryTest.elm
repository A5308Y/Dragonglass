module SummaryTest exposing (suite)

import Atlas.Summary as Summary exposing (DayData)
import Expect
import Json.Encode as E
import Test exposing (Test, describe, test)


night : List ( String, E.Value ) -> E.Value
night overrides =
    let
        base =
            [ ( "id", E.string "s1" )
            , ( "day", E.string "2026-10-01" )
            , ( "type", E.string "long_sleep" )
            , ( "bedtime_start", E.string "2026-09-30T23:41:12+02:00" )
            , ( "total_sleep_duration", E.int 27000 )
            , ( "deep_sleep_duration", E.int 4830 )
            , ( "rem_sleep_duration", E.int 5400 )
            , ( "latency", E.int 600 )
            , ( "efficiency", E.int 91 )
            , ( "average_hrv", E.float 41.6 )
            , ( "lowest_heart_rate", E.int 48 )
            , ( "average_heart_rate", E.float 53.25 )
            ]
    in
    E.object (List.filter (\( k, _ ) -> not (List.any (\( o, _ ) -> o == k) overrides)) base ++ overrides)


data : DayData
data =
    { dailySleep = Just (E.object [ ( "id", E.string "d" ), ( "day", E.string "2026-10-01" ), ( "score", E.int 82 ) ])
    , sleeps = [ night [] ]
    , readiness = Just (E.object [ ( "id", E.string "r" ), ( "day", E.string "2026-10-01" ), ( "score", E.int 77 ) ])
    , activity = Just (E.object [ ( "id", E.string "a" ), ( "day", E.string "2026-10-01" ), ( "score", E.int 90 ), ( "steps", E.int 10234 ) ])
    , sessions = []
    }


showProps : List ( String, Maybe E.Value ) -> List ( String, String )
showProps =
    List.map (Tuple.mapSecond (Maybe.map (E.encode 0) >> Maybe.withDefault "null"))


suite : Test
suite =
    describe "Atlas.Summary"
        [ describe "mainSleep"
            [ test "prefers the long sleep over naps" <|
                \_ ->
                    Summary.mainSleep [ night [ ( "id", E.string "nap" ), ( "type", E.string "late_nap" ), ( "total_sleep_duration", E.int 40000 ) ], night [] ]
                        |> Expect.equal (Just (night []))
            , test "falls back to the longest sleep period and ignores deleted ones" <|
                \_ ->
                    let
                        b =
                            night [ ( "id", E.string "b" ), ( "type", E.string "sleep" ), ( "total_sleep_duration", E.int 20000 ) ]
                    in
                    ( Summary.mainSleep
                        [ night [ ( "id", E.string "a" ), ( "type", E.string "sleep" ), ( "total_sleep_duration", E.int 10000 ) ]
                        , b
                        , night [ ( "id", E.string "gone" ), ( "type", E.string "deleted" ), ( "total_sleep_duration", E.int 30000 ) ]
                        ]
                    , Summary.mainSleep [ night [ ( "type", E.string "deleted" ) ] ]
                    )
                        |> Expect.equal ( Just b, Nothing )
            ]
        , describe "nightMetrics"
            [ test "converts durations to minutes and rounds" <|
                \_ ->
                    Summary.nightMetrics data
                        |> Expect.equal
                            { sleepScore = Just 82
                            , readiness = Just 77
                            , hrv = Just 42
                            , lowestHr = Just 48
                            , averageHr = Just 53
                            , totalSleep = Just 450
                            , deepSleep = Just 81
                            , remSleep = Just 90
                            , latency = Just 10
                            , efficiency = Just 91
                            }
            , test "is empty without data" <|
                \_ -> Summary.nightMetrics Summary.emptyDay |> .sleepScore |> Expect.equal Nothing
            ]
        , test "bedtime minutes run past midnight" <|
            \_ ->
                ( Summary.bedtimeMinutes data, Summary.bedtimeMinutes { data | sleeps = [] } )
                    |> Expect.equal ( Just (23 * 60 + 41), Nothing )
        , test "bedtime uses the wall-clock time Oura recorded" <|
            \_ -> ( Summary.bedtime data, Summary.bedtime { data | sleeps = [] } ) |> Expect.equal ( Just "23:41", Nothing )
        , describe "properties"
            [ test "collects headline numbers and sorted, unique tags" <|
                \_ ->
                    Summary.properties data [ "sauna", "alcohol", "sauna" ] Nothing Nothing Nothing
                        |> showProps
                        |> Expect.equal
                            [ ( "oura_sleep_score", "82" )
                            , ( "oura_readiness", "77" )
                            , ( "oura_activity", "90" )
                            , ( "oura_steps", "10234" )
                            , ( "oura_workout", "null" )
                            , ( "oura_meditation", "null" )
                            , ( "oura_hrv", "42" )
                            , ( "oura_lowest_hr", "48" )
                            , ( "oura_sleep_total", "450" )
                            , ( "oura_sleep_deep", "81" )
                            , ( "oura_sleep_rem", "90" )
                            , ( "oura_sleep_latency", "10" )
                            , ( "oura_bedtime", "\"23:41\"" )
                            , ( "atlas_outside", "null" )
                            , ( "atlas_daylight_outside", "null" )
                            , ( "atlas_first_daylight_outside", "null" )
                            , ( "atlas_outdoor_light", "null" )
                            , ( "atlas_screen_mac", "null" )
                            , ( "atlas_screen_after_21", "null" )
                            , ( "atlas_screen_before_bed", "null" )
                            , ( "atlas_kcal", "null" )
                            , ( "atlas_last_meal", "null" )
                            , ( "atlas_last_caffeine", "null" )
                            , ( "atlas_tags", "[\"alcohol\",\"sauna\"]" )
                            ]
            , test "has nothing for missing values and no tags" <|
                \_ ->
                    Summary.properties { data | activity = Nothing } [] Nothing Nothing Nothing
                        |> List.filter (\( k, _ ) -> k == "oura_steps" || k == "atlas_tags")
                        |> showProps
                        |> Expect.equal [ ( "oura_steps", "null" ), ( "atlas_tags", "null" ) ]
            ]
        , test "writes location exposure when the day is known" <|
            \_ ->
                Summary.properties data [] (Just { outside = 210, daylightOutside = Just 192, firstDaylightOutside = Just 480, outdoorLight = Just 23.456 }) Nothing Nothing
                    |> List.filter (\( k, _ ) -> String.contains "outside" k || String.contains "light" k)
                    |> showProps
                    |> Expect.equal [ ( "atlas_outside", "210" ), ( "atlas_daylight_outside", "192" ), ( "atlas_first_daylight_outside", "\"08:00\"" ), ( "atlas_outdoor_light", "23.5" ) ]
        , describe "propertyChanges"
            [ test "is empty when the note is up to date" <|
                \_ ->
                    Summary.propertyChanges
                        (E.object [ ( "oura_sleep_score", E.int 82 ), ( "atlas_tags", E.list E.string [ "alcohol" ] ), ( "other", E.string "x" ) ])
                        [ ( "oura_sleep_score", Just (E.int 82) ), ( "atlas_tags", Just (E.list E.string [ "alcohol" ]) ), ( "oura_hrv", Nothing ) ]
                        |> Expect.equal []
            , test "lists changed, added and removed properties" <|
                \_ ->
                    Summary.propertyChanges
                        (E.object [ ( "oura_sleep_score", E.int 80 ), ( "oura_hrv", E.int 40 ) ])
                        [ ( "oura_sleep_score", Just (E.int 82) ), ( "atlas_tags", Just (E.list E.string [ "alcohol" ]) ), ( "oura_hrv", Nothing ) ]
                        |> showProps
                        |> Expect.equal [ ( "oura_sleep_score", "82" ), ( "atlas_tags", "[\"alcohol\"]" ), ( "oura_hrv", "null" ) ]
            ]
        ]
