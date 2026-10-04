module ActivityTest exposing (suite)

import Expect
import Json.Encode as E
import Oura.Activity as Activity exposing (Level(..))
import Oura.Zone as Zone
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
    describe "Oura.Activity"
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
        , test "has nothing without a timestamp" <|
            \_ -> Activity.slots (E.object [ ( "class_5_min", E.string "34" ) ]) |> Expect.equal []
        ]
