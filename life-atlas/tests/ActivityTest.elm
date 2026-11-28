module ActivityTest exposing (suite)

import Dict
import Expect
import Helpers exposing (day)
import Json.Encode as E
import Atlas.Activity as Activity exposing (Level(..))
import Atlas.Day as Day
import Atlas.Numbers as Numbers
import Atlas.Zone as Zone
import Test exposing (Test, describe, test)


start : Int
start =
    Zone.isoToMillis "2026-10-03T04:00:00+02:00" |> Maybe.withDefault 0


record : E.Value
record =
    E.object
        [ ( "timestamp", E.string "2026-10-03T04:00:00+02:00" )
        , ( "class_5_min", E.string "0125" )
        , ( "met"
          , E.object
                [ ( "interval", E.float 60 )
                , ( "timestamp", E.string "2026-10-03T04:00:00+02:00" )
                , ( "items", E.list E.float (List.repeat 5 0.9 ++ List.repeat 5 1 ++ [ 1, 1, 2, 2, 4 ] ++ List.repeat 5 7) )
                ]
          )
        ]


suite : Test
suite =
    describe "Atlas.Activity"
        [ test "turns a daily_activity record into 5-minute slots from 4:00" <|
            \_ ->
                Activity.slots record
                    |> List.map (\s -> ( (s.start - start) // 60000, s.level, s.met |> Maybe.map (\m -> round (m * 10)) ))
                    |> Expect.equal
                        [ ( 0, Just NonWear, Just 9 )
                        , ( 5, Just Rest, Just 10 )
                        , ( 10, Just Inactive, Just 20 )
                        , ( 15, Just High, Just 70 )
                        ]
        , test "keeps the classes when MET is missing" <|
            \_ ->
                Activity.slots (E.object [ ( "timestamp", E.string "2026-10-03T04:00:00+02:00" ), ( "class_5_min", E.string "34" ) ])
                    |> List.map (\s -> ( s.level, s.met ))
                    |> Expect.equal [ ( Just Low, Nothing ), ( Just Medium, Nothing ) ]
        , test "finds the slot for a moment" <|
            \_ ->
                Activity.slotAt (Activity.slots record) (start + 12 * 60000)
                    |> Maybe.andThen .level
                    |> Expect.equal (Just Inactive)
        , describe "conditions"
            [ test "steps above median, 30 active minutes and evening activity, per day" <|
                \_ ->
                    let
                        dayRecord d steps medium high classes =
                            E.object
                                [ ( "day", E.string d )
                                , ( "steps", E.int steps )
                                , ( "medium_activity_time", E.int medium )
                                , ( "high_activity_time", E.int high )
                                , ( "class_5_min", E.string classes )
                                ]

                        -- 180 slots take the day from 4:00 to 19:00.
                        quiet =
                            String.repeat 180 "2"

                        records =
                            [ dayRecord "2026-10-01" 4000 600 0 (quiet ++ "2222")
                            , dayRecord "2026-10-02" 12000 1200 900 (quiet ++ "4452")
                            , dayRecord "2026-10-03" 8000 1800 0 (String.repeat 177 "2" ++ "555" ++ "22")
                            , dayRecord "2026-09-01" 99999 0 0 ""
                            ]

                        show c =
                            ( c.name, Dict.toList c.days |> List.map (\( d, yes ) -> ( Day.toString (Day.fromInt d), yes )) )
                    in
                    Activity.conditions records [ day "2026-10-01", day "2026-10-02", day "2026-10-03" ]
                        |> List.map show
                        |> Expect.equal
                            [ ( "steps above median (activity)", [ ( "2026-10-01", False ), ( "2026-10-02", True ), ( "2026-10-03", False ) ] )
                            , ( "active 30m+ (activity)", [ ( "2026-10-01", False ), ( "2026-10-02", True ), ( "2026-10-03", True ) ] )
                            , ( "evening activity (activity)", [ ( "2026-10-01", False ), ( "2026-10-02", True ), ( "2026-10-03", False ) ] )
                            ]
            , test "durations read as hours and minutes" <|
                \_ ->
                    [ Numbers.duration 391, Numbers.duration 45.4, Numbers.duration 60, Numbers.signedDuration 23.4, Numbers.signedDuration -65, Numbers.signedDuration 0.2 ]
                        |> Expect.equal [ "6 h 31 min", "45 min", "1 h 00 min", "+23 min", "−1 h 05 min", "0 min" ]
            , test "median needs two values" <|
                \_ -> ( Numbers.median [ 3 ], Numbers.median [ 4, 1, 3 ], Numbers.median [ 4, 1 ] ) |> Expect.equal ( Nothing, Just 3, Just 2.5 )
            ]
        , test "has nothing without a timestamp" <|
            \_ -> Activity.slots (E.object [ ( "class_5_min", E.string "34" ) ]) |> Expect.equal []
        ]
