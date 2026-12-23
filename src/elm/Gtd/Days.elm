module Gtd.Days exposing (DayProgress, dayDecoder, dayText, level, monthLabel, weeksOf)

{-| What got done on each day, as a grid of weeks: shared by the Action Board and the Statistics view.
The counts come from `src/domain/progress.ts`.
-}

import Html exposing (Html, span, text)
import Html.Attributes exposing (attribute, class)
import Json.Decode as Decode exposing (Decoder)
import Kit.Date as Date
import Kit.Ui as Ui


{-| One day's count, as `src/domain/progress.ts` makes it.
-}
type alias DayProgress =
    { date : String, done : Int, sittings : Int }


dayDecoder : Decoder DayProgress
dayDecoder =
    Decode.map3 DayProgress
        (Decode.field "date" Decode.string)
        (Decode.field "done" Decode.int)
        (Decode.field "sittings" Decode.int)


{-| Days in weeks from Monday, as the host sends them (the last week may be short).
-}
weeksOf : List DayProgress -> List (List DayProgress)
weeksOf days =
    case days of
        [] ->
            []

        _ ->
            List.take 7 days :: weeksOf (List.drop 7 days)


{-| Above a week's column: the month's short name in the week its first days fall in, else nothing.
-}
monthLabel : String -> List DayProgress -> Html msg
monthLabel className week =
    let
        first =
            List.head week |> Maybe.map .date |> Maybe.withDefault ""

        dayOfMonth =
            String.slice 8 10 first |> String.toInt |> Maybe.withDefault 99

        name =
            case String.slice 5 7 first of
                "01" ->
                    "Jan"

                "02" ->
                    "Feb"

                "03" ->
                    "Mar"

                "04" ->
                    "Apr"

                "05" ->
                    "May"

                "06" ->
                    "Jun"

                "07" ->
                    "Jul"

                "08" ->
                    "Aug"

                "09" ->
                    "Sep"

                "10" ->
                    "Oct"

                "11" ->
                    "Nov"

                _ ->
                    "Dec"
    in
    span [ class className, attribute "aria-hidden" "true" ]
        [ text
            (if dayOfMonth <= 7 then
                name

             else
                ""
            )
        ]


{-| How dark a day is drawn, from 0 for nothing done to 4.
-}
level : DayProgress -> Int
level day =
    let
        total =
            day.done + day.sittings
    in
    if total == 0 then
        0

    else if total <= 2 then
        1

    else if total <= 4 then
        2

    else if total <= 7 then
        3

    else
        4


{-| What a day held, in words.
-}
dayText : String -> DayProgress -> String
dayText today day =
    (if day.date == today then
        "Today"

     else
        Date.display day.date
    )
        ++ ": "
        ++ (if day.done == 0 && day.sittings == 0 then
                if day.date == today then
                    "nothing done yet"

                else
                    "nothing done"

            else
                [ if day.done > 0 then
                    Ui.plural day.done "Action" ++ " done"

                  else
                    ""
                , if day.sittings > 0 then
                    Ui.plural day.sittings "Sitting"

                  else
                    ""
                ]
                    |> List.filter ((/=) "")
                    |> String.join ", "
           )
