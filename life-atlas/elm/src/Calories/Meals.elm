module Calories.Meals exposing
    ( DayStats
    , Eaten
    , Input
    , Meal
    , Size(..)
    , conditions
    , dayStats
    , eatenOn
    , input
    , inputDecoder
    , meals
    , sizeLabel
    )

{-| What the calorie log says about a day, for the timeline, the daily notes
and the tag report.

Times are only known for entries logged on the day they are filed under: their
`loggedAt` is when they were entered, which for those is taken as when they were
eaten. An entry added later for an earlier day has no time. Days with such
entries are left out of every timing question rather than guessed at.

For timing, a day runs from 4:00 to 4:00 like Oura's activity day, so a snack
at 0:30 belongs to the evening before, which is the one followed by that night.
Minutes are counted from the day's midnight and run up to 28:00.

-}

import Calories.Catalog as Catalog exposing (Catalog)
import Calories.Log as Log exposing (Log)
import Dict exposing (Dict)
import Json.Decode as D
import Atlas.Day as Day exposing (Day)
import Atlas.Numbers exposing (median)
import Atlas.Tags as Tags


{-| The log, indexed once: by the 4:00-to-4:00 day for timing, and the calorie
totals by calendar day, as in the calorie log.
-}
type alias Input =
    { byDay : Dict Int (List Eaten)
    , calendarKcal : Dict Int Float
    }


input : Log -> Catalog -> Input
input log catalog =
    let
        entries =
            Log.liveEntries log
                |> List.map (\e -> ( e.day, eaten catalog e ))
    in
    { byDay =
        List.foldr
            (\( _, e ) -> Dict.update (Day.toInt e.day) (Maybe.withDefault [] >> (::) e >> Just))
            Dict.empty
            entries
    , calendarKcal =
        List.foldl
            (\( day, e ) -> Dict.update (Day.toInt day) (Maybe.withDefault 0 >> (+) (Maybe.withDefault 0 e.kcal) >> Just))
            Dict.empty
            entries
    }


{-| The log and the foods note, `{ log, foods: { path, text } }`. Presets don't
matter here.
-}
inputDecoder : D.Decoder Input
inputDecoder =
    D.map2 input
        (D.field "log" Log.decoder)
        (D.field "foods"
            (D.map2 Tuple.pair
                (D.field "path" D.string)
                (D.field "text" (D.nullable D.string) |> D.map (Maybe.withDefault ""))
            )
            |> D.map (\foods -> Catalog.fromFiles { foods = foods, presets = ( "", "" ) })
        )


{-| A logged portion as the analysis sees it. `minute` is `Nothing` when the
time isn't known; `day` is then the day it is filed under.
-}
type alias Eaten =
    { day : Day
    , minute : Maybe Int
    , food : String
    , grams : Int
    , kcal : Maybe Float
    , categories : List String
    }


type alias Meal =
    { day : Day
    , start : Int
    , end : Int
    , kcal : Float
    , items : List Eaten
    , size : Size
    }


type Size
    = Snack
    | RegularMeal
    | LargeMeal


sizeLabel : Size -> String
sizeLabel size =
    case size of
        Snack ->
            "Snack"

        RegularMeal ->
            "Meal"

        LargeMeal ->
            "Large meal"


sizeOf : Float -> Size
sizeOf kcal =
    if kcal < 250 then
        Snack

    else if kcal < 700 then
        RegularMeal

    else
        LargeMeal


{-| Entries more than this far apart are separate meals.
-}
mealGap : Int
mealGap =
    45


{-| Below this, eating doesn't count as the last meal: a coffee with milk or a
glass of water isn't dinner.
-}
mealKcal : Float
mealKcal =
    100


dayStart : Int
dayStart =
    4 * 60


eaten : Catalog -> Log.Entry -> Eaten
eaten catalog entry =
    let
        food =
            Catalog.food catalog entry.food

        base =
            { day = entry.day
            , minute = Nothing
            , food = entry.food
            , grams = entry.grams
            , kcal = Maybe.map (\f -> f.kcalPer100g * toFloat entry.grams / 100) food
            , categories = food |> Maybe.map .categories |> Maybe.withDefault []
            }
    in
    case entry.loggedAt of
        Just clock ->
            if entry.loggedOn == Just entry.day then
                let
                    m =
                        Tags.clockMinutes clock
                in
                if m < dayStart then
                    { base | day = Day.add -1 entry.day, minute = Just (m + 24 * 60) }

                else
                    { base | minute = Just m }

            else
                base

        Nothing ->
            base


{-| Everything belonging to the 4:00-to-4:00 day.
-}
eatenOn : Input -> Day -> List Eaten
eatenOn indexed day =
    Dict.get (Day.toInt day) indexed.byDay |> Maybe.withDefault []


{-| The day's timed entries in meals: entries less than `mealGap` minutes apart
belong together.
-}
meals : List Eaten -> List Meal
meals items =
    let
        timed =
            items
                |> List.filterMap (\e -> Maybe.map (\m -> ( m, e )) e.minute)
                |> List.sortBy Tuple.first

        group ( m, e ) acc =
            case acc of
                ( last, current ) :: rest ->
                    if m - last <= mealGap then
                        ( m, current ++ [ ( m, e ) ] ) :: rest

                    else
                        ( m, [ ( m, e ) ] ) :: acc

                [] ->
                    [ ( m, [ ( m, e ) ] ) ]

        toMeal group_ =
            case group_ of
                ( start, first ) :: _ ->
                    let
                        kcal =
                            List.filterMap (Tuple.second >> .kcal) group_ |> List.sum
                    in
                    Just
                        { day = first.day
                        , start = start
                        , end = List.map Tuple.first group_ |> List.maximum |> Maybe.withDefault start
                        , kcal = kcal
                        , items = List.map Tuple.second group_
                        , size = sizeOf kcal
                        }

                [] ->
                    Nothing
    in
    List.foldl group [] timed
        |> List.reverse
        |> List.filterMap (Tuple.second >> toMeal)


{-| What a day's note and the timeline's tiles show. `kcal` is the calendar
day's total, as in the calorie log; the times belong to the 4:00-to-4:00 day
and are `Nothing` when it has entries without a time.
-}
type alias DayStats =
    { kcal : Maybe Float
    , timed : Bool
    , lastMeal : Maybe Int
    , lastCaffeine : Maybe Int
    , meals : List Meal
    }


dayStats : Input -> Day -> DayStats
dayStats indexed day =
    let
        items =
            eatenOn indexed day

        timed =
            not (List.isEmpty items) && List.all (\e -> e.minute /= Nothing) items

        dayMeals =
            meals items

        ifTimed value =
            if timed then
                value

            else
                Nothing
    in
    { kcal = Dict.get (Day.toInt day) indexed.calendarKcal
    , timed = timed
    , lastMeal = dayMeals |> List.filter (\m -> m.kcal >= mealKcal) |> List.map .end |> List.maximum |> ifTimed
    , lastCaffeine = items |> List.filter (has "caffeine") |> List.filterMap .minute |> List.maximum |> ifTimed
    , meals = dayMeals
    }


has : String -> Eaten -> Bool
has category e =
    List.member category e.categories



-- REPORT


{-| Rows for the tag report, like the activity and location ones: each is true
or false on the days where the log can answer it. `bedtimeAfter` gives the
bedtime of the night after a day, in minutes after that day's midnight.
-}
conditions : Input -> (Day -> Maybe Int) -> List Day -> List { name : String, description : String, days : Dict Int Bool }
conditions indexed bedtimeAfter days =
    let
        perDay =
            days
                |> List.map
                    (\day ->
                        let
                            items =
                                eatenOn indexed day
                        in
                        { day = day
                        , items = items
                        , stats = dayStats indexed day
                        }
                    )

        condition name description test =
            { name = name
            , description = description
            , days =
                perDay
                    |> List.filterMap (\d -> test d |> Maybe.map (Tuple.pair (Day.toInt d.day)))
                    |> Dict.fromList
            }

        whenTimed test d =
            if d.stats.timed then
                Just (test d)

            else
                Nothing

        logged d =
            not (List.isEmpty d.items)

        kcalMedian =
            perDay |> List.filterMap (.stats >> .kcal) |> median
    in
    [ condition "caffeine after 14:00 (food)"
        "something in the category caffeine at 14:00 or later"
        (whenTimed (.items >> List.any (\e -> has "caffeine" e && Maybe.withDefault 0 e.minute >= 14 * 60)))
    , condition "alcohol (food)"
        "something in the category alcohol, at any time"
        (\d ->
            if logged d then
                Just (List.any (has "alcohol") d.items)

            else
                Nothing
        )
    , condition "large meal after 19:00 (food)"
        "a meal of 700 kcal or more starting at 19:00 or later"
        (whenTimed (.stats >> .meals >> List.any (\m -> m.size == LargeMeal && m.start >= 19 * 60)))
    , condition "eating after 21:00 (food)"
        "a meal or snack of 100 kcal or more at 21:00 or later"
        (whenTimed (.stats >> .lastMeal >> Maybe.map (\m -> m >= 21 * 60) >> Maybe.withDefault False))
    , condition "last meal within 3h of bed (food)"
        "the last meal or snack of 100 kcal or more less than 3 hours before going to bed"
        (\d ->
            case ( d.stats.timed, d.stats.lastMeal, bedtimeAfter d.day ) of
                ( True, Just last, Just bed ) ->
                    Just (bed - last < 180)

                _ ->
                    Nothing
        )
    ]
        ++ (case kcalMedian of
                Just m ->
                    [ condition "calories above median (food)"
                        ("more eaten than your median day of " ++ String.fromInt (round m) ++ " kcal")
                        (.stats >> .kcal >> Maybe.map (\k -> k > m))
                    ]

                Nothing ->
                    []
           )
