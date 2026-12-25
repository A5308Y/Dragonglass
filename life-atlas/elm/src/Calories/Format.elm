module Calories.Format exposing
    ( formatDate
    , formatDayMonth
    , formatEntryGrams
    , formatKcal
    , formatNumber
    , weekdayName
    , weekdayShortName
    )

import Calories.CalendarDate as CalendarDate exposing (Date)
import Calories.Types exposing (Entry)
import Kit.Date



-- FORMATTING


{-| Blank for a manual entry: its grams are the unit trick that lets the weight
field stand in for calories, not a measurement, and a gram value printed beside
its calorie value would claim something that was never on a scale. The visual
unit lives in the column header.
-}
formatEntryGrams : Entry -> String
formatEntryGrams entry =
    if entry.manual then
        ""

    else
        String.fromInt entry.grams


formatDate : Date -> String
formatDate date =
    weekdayName (CalendarDate.weekday date) ++ ", " ++ Kit.Date.display (CalendarDate.toIso date)


{-| Without the year, for days close to today: `21.12.`
-}
formatDayMonth : Date -> String
formatDayMonth date =
    let
        parts =
            CalendarDate.toParts date

        twoDigits =
            String.fromInt >> String.padLeft 2 '0'
    in
    twoDigits parts.day ++ "." ++ twoDigits parts.month ++ "."


weekdayName : Int -> String
weekdayName index =
    [ "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday" ]
        |> List.drop index
        |> List.head
        |> Maybe.withDefault ""


weekdayShortName : Int -> String
weekdayShortName index =
    [ "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun" ]
        |> List.drop index
        |> List.head
        |> Maybe.withDefault ""


formatKcal : Float -> String
formatKcal value =
    String.fromInt (round value)


{-| At most one decimal, and none at all for whole numbers.
-}
formatNumber : Float -> String
formatNumber value =
    let
        rounded =
            toFloat (round (value * 10)) / 10
    in
    if rounded == toFloat (round rounded) then
        String.fromInt (round rounded)

    else
        String.fromFloat rounded
