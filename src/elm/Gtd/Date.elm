module Gtd.Date exposing (display)

{-| Dates as the views show them: the German way, `26.11.2026`.

Everything stored and compared keeps the ISO form (`2026-11-26`), which sorts as text;
only what is drawn goes through here.

-}


{-| A stored day, or a text that starts with one, written the German way:
`2026-11-26` reads `26.11.2026`, `2026-11-26 08:30` and `2026-11-26T08:30` read
`26.11.2026 08:30`. Anything else comes back as it is.
-}
display : String -> String
display value =
    case String.split "-" (String.left 10 value) of
        [ year, month, day ] ->
            if String.length year == 4 && String.length month == 2 && String.length day == 2 && List.all isDigits [ year, month, day ] then
                day ++ "." ++ month ++ "." ++ year ++ timePart (String.dropLeft 10 value)

            else
                value

        _ ->
            value


timePart : String -> String
timePart rest =
    if String.startsWith "T" rest then
        " " ++ String.slice 1 6 rest

    else
        rest


isDigits : String -> Bool
isDigits text =
    not (String.isEmpty text) && String.all Char.isDigit text
