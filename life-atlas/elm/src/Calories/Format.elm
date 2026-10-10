module Calories.Format exposing
    ( formatDate
    , formatDayDotMonth
    , formatDayMonth
    , formatEntryGrams
    , formatKcal
    , formatNumber
    , formatShortDayMonth
    , weekdayName
    , weekdayShortName
    )

import Calories.CalendarDate as CalendarDate exposing (Date)
import Calories.Food as Food
import Calories.Types exposing (Entry)



-- FORMATTING


{-| Blank for a manual entry: its grams are the unit trick that lets the weight
field stand in for calories, not a measurement, and a gram value printed beside
its calorie value would claim something that was never on a scale. The visual
unit lives in the column header.
-}
formatEntryGrams : Entry -> String
formatEntryGrams entry =
    if entry.food == Food.manualEntry then
        ""

    else
        String.fromInt entry.grams


formatDate : Date -> String
formatDate date =
    String.concat
        [ weekdayName (CalendarDate.weekday date)
        , ", "
        , formatDayMonth date
        , " "
        , String.fromInt (CalendarDate.toParts date).year
        ]


formatDayMonth : Date -> String
formatDayMonth date =
    let
        parts =
            CalendarDate.toParts date
    in
    String.fromInt parts.day ++ " " ++ monthName parts.month


formatShortDayMonth : Date -> String
formatShortDayMonth date =
    let
        parts =
            CalendarDate.toParts date
    in
    String.fromInt parts.day ++ " " ++ shortMonthName parts.month


{-| The compact form the axis ticks need, e.g. "15/7".
-}
formatDayDotMonth : Date -> String
formatDayDotMonth date =
    let
        parts =
            CalendarDate.toParts date
    in
    String.fromInt parts.day ++ "/" ++ String.fromInt parts.month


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


monthName : Int -> String
monthName month =
    [ "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December" ]
        |> List.drop (month - 1)
        |> List.head
        |> Maybe.withDefault ""


shortMonthName : Int -> String
shortMonthName month =
    [ "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" ]
        |> List.drop (month - 1)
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
