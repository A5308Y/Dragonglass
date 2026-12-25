module Atlas.Weekday exposing (conditions, name)

{-| The day of the week as yes/no facts for the sleep report: one per
weekday, true on that weekday and false on every other day.
-}

import Atlas.Day as Day exposing (Day)
import Dict exposing (Dict)


{-| "Monday" for 0 through "Sunday" for 6, as from `Day.weekday`.
-}
name : Int -> String
name index =
    case index of
        0 ->
            "Monday"

        1 ->
            "Tuesday"

        2 ->
            "Wednesday"

        3 ->
            "Thursday"

        4 ->
            "Friday"

        5 ->
            "Saturday"

        _ ->
            "Sunday"


conditions : List Day -> List { name : String, description : String, days : Dict Int Bool }
conditions days =
    List.range 0 6
        |> List.map
            (\index ->
                { name = name index ++ " (weekday)"
                , description = "the night from " ++ name index ++ " to " ++ name (modBy 7 (index + 1)) ++ ", against all other nights"
                , days =
                    days
                        |> List.map (\d -> ( Day.toInt d, Day.weekday d == index ))
                        |> Dict.fromList
                }
            )
