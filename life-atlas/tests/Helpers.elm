module Helpers exposing (day, month)

import Atlas.Day as Day exposing (Day, Month)


{-| A day from a literal; a typo in a test is a crash, not a silent default.
-}
day : String -> Day
day s =
    case Day.fromString s of
        Just d ->
            d

        Nothing ->
            Debug.todo ("Bad day in test: " ++ s)


month : String -> Month
month s =
    Day.monthOf (day (s ++ "-01"))
