module WeekdayTest exposing (suite)

import Atlas.Day as Day
import Atlas.Weekday as Weekday
import Dict
import Expect
import Helpers exposing (day)
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "Atlas.Weekday"
        [ test "one condition per weekday, true only on that day" <|
            \_ ->
                -- 2026-11-28 is a Saturday.
                Weekday.conditions [ day "2026-11-28", day "2026-11-29", day "2026-11-30" ]
                    |> List.map (\c -> ( c.name, Dict.values c.days ))
                    |> Expect.equal
                        [ ( "Monday (weekday)", [ False, False, True ] )
                        , ( "Tuesday (weekday)", [ False, False, False ] )
                        , ( "Wednesday (weekday)", [ False, False, False ] )
                        , ( "Thursday (weekday)", [ False, False, False ] )
                        , ( "Friday (weekday)", [ False, False, False ] )
                        , ( "Saturday (weekday)", [ True, False, False ] )
                        , ( "Sunday (weekday)", [ False, True, False ] )
                        ]
        , test "describes the night after the day" <|
            \_ ->
                Weekday.conditions [ day "2026-11-29" ]
                    |> List.drop 6
                    |> List.map .description
                    |> Expect.equal [ "the night from Sunday to Monday, against all other nights" ]
        , test "keys are the days" <|
            \_ ->
                Weekday.conditions [ day "2026-11-28" ]
                    |> List.map (.days >> Dict.keys)
                    |> List.head
                    |> Expect.equal (Just [ Day.toInt (day "2026-11-28") ])
        ]
