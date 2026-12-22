module MealsTest exposing (suite)

import Atlas.Day as Day exposing (Day)
import Atlas.Tags as Tags
import Calories.Catalog as Catalog
import Calories.Log as Log
import Calories.Meals as Meals exposing (Input, Size(..))
import Dict
import Expect
import Helpers exposing (day)
import Test exposing (Test, describe, test)


foods : String
foods =
    """| Food | kcal per 100 g | Categories |
|---|--:|---|
| Brot | 250 | |
| Pasta | 160 | |
| Kaffee | 2 | caffeine |
| Bier | 40 | alcohol |
"""


{-| An entry logged on its own day at the given time, or (with `loggedOn`)
later.
-}
entry : String -> String -> String -> Int -> Maybe String -> Log.Entry
entry id d time grams loggedOn =
    { id = id
    , day = day d
    , food =
        case String.split "/" id of
            food :: _ ->
                food

            [] ->
                id
    , grams = grams
    , loggedOn = Just (day (Maybe.withDefault d loggedOn))
    , loggedAt = Tags.clockFromString time
    , updatedAt = 1
    , deleted = False
    }


input : List Log.Entry -> Input
input entries =
    Meals.input { entries = entries, values = [] }
        (Catalog.fromFiles { foods = ( "Foods.md", foods ), presets = ( "", "" ) })


stats : List Log.Entry -> String -> Meals.DayStats
stats entries d =
    Meals.dayStats (input entries) (day d)


conditionDays : List Log.Entry -> (Day -> Maybe Int) -> String -> List ( Int, Bool )
conditionDays entries bedtime name =
    Meals.conditions (input entries) bedtime [ day "2026-10-01", day "2026-10-02" ]
        |> List.filter (\c -> c.name == name)
        |> List.concatMap (.days >> Dict.toList)
        |> List.map (Tuple.mapFirst (\d -> Day.diff (day "2026-10-01") (Day.fromInt d)))


suite : Test
suite =
    describe "Calories.Meals"
        [ describe "meals"
            [ test "entries close together are one meal; a gap starts the next" <|
                \_ ->
                    Meals.eatenOn
                        (input
                            [ entry "Brot/1" "2026-10-01" "08:00" 100 Nothing
                            , entry "Kaffee/1" "2026-10-01" "08:30" 150 Nothing
                            , entry "Pasta/1" "2026-10-01" "19:00" 500 Nothing
                            ]
                        )
                        (day "2026-10-01")
                        |> Meals.meals
                        |> List.map (\m -> ( m.start, m.end, ( round m.kcal, m.size ) ))
                        |> Expect.equal [ ( 480, 510, ( 253, RegularMeal ) ), ( 1140, 1140, ( 800, LargeMeal ) ) ]
            , test "a snack after midnight belongs to the evening before" <|
                \_ ->
                    stats [ entry "Brot/1" "2026-10-02" "00:30" 40 Nothing ] "2026-10-01"
                        |> .lastMeal
                        |> Expect.equal (Just (24 * 60 + 30))
            , test "the calendar day's kcal stay with the calendar day" <|
                \_ ->
                    ( (stats [ entry "Brot/1" "2026-10-02" "00:30" 40 Nothing ] "2026-10-01").kcal
                    , (stats [ entry "Brot/1" "2026-10-02" "00:30" 40 Nothing ] "2026-10-02").kcal
                    )
                        |> Expect.equal ( Nothing, Just 100 )
            , test "small things don't count as the last meal" <|
                \_ ->
                    stats
                        [ entry "Pasta/1" "2026-10-01" "19:00" 300 Nothing
                        , entry "Kaffee/1" "2026-10-01" "21:00" 150 Nothing
                        ]
                        "2026-10-01"
                        |> (\s -> ( s.lastMeal, s.lastCaffeine ))
                        |> Expect.equal ( Just (19 * 60), Just (21 * 60) )
            , test "an entry added later for the day makes its times unknown" <|
                \_ ->
                    stats
                        [ entry "Pasta/1" "2026-10-01" "19:00" 300 Nothing
                        , entry "Brot/1" "2026-10-01" "09:00" 100 (Just "2026-10-02")
                        ]
                        "2026-10-01"
                        |> (\s -> ( s.timed, s.lastMeal, Maybe.map round s.kcal ))
                        |> Expect.equal ( False, Nothing, Just 730 )
            ]
        , describe "conditions"
            [ test "caffeine after 14:00, only on days with known times" <|
                \_ ->
                    conditionDays
                        [ entry "Kaffee/1" "2026-10-01" "15:00" 150 Nothing
                        , entry "Kaffee/2" "2026-10-02" "08:00" 150 Nothing
                        , entry "Brot/2" "2026-10-02" "12:00" 100 (Just "2026-10-03")
                        ]
                        (always Nothing)
                        "caffeine after 14:00 (food)"
                        |> Expect.equal [ ( 0, True ) ]
            , test "alcohol needs no time" <|
                \_ ->
                    conditionDays
                        [ entry "Bier/1" "2026-10-01" "20:00" 500 (Just "2026-10-02")
                        , entry "Brot/1" "2026-10-02" "08:00" 100 Nothing
                        ]
                        (always Nothing)
                        "alcohol (food)"
                        |> Expect.equal [ ( 0, True ), ( 1, False ) ]
            , test "last meal within 3h of bed, against the bedtime after the day" <|
                \_ ->
                    conditionDays
                        [ entry "Pasta/1" "2026-10-01" "21:30" 300 Nothing
                        , entry "Pasta/2" "2026-10-02" "18:00" 300 Nothing
                        ]
                        (\d ->
                            if d == day "2026-10-01" then
                                Just (23 * 60 + 30)

                            else
                                Just (24 * 60 + 10)
                        )
                        "last meal within 3h of bed (food)"
                        |> Expect.equal [ ( 0, True ), ( 1, False ) ]
            , test "calories above median compares logged days" <|
                \_ ->
                    conditionDays
                        [ entry "Pasta/1" "2026-10-01" "12:00" 1000 Nothing
                        , entry "Brot/1" "2026-10-02" "12:00" 100 Nothing
                        ]
                        (always Nothing)
                        "calories above median (food)"
                        |> Expect.equal [ ( 0, True ), ( 1, False ) ]
            ]
        ]
