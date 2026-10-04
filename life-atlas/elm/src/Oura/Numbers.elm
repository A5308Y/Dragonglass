module Oura.Numbers exposing (median)

{-| Small numeric helpers shared by the report's conditions.
-}


{-| The median of at least two values; `Nothing` below that, since "above the
median" means nothing for a single day.
-}
median : List Float -> Maybe Float
median values =
    let
        sorted =
            List.sort values

        n =
            List.length sorted

        at i =
            List.head (List.drop i sorted)
    in
    if n < 2 then
        Nothing

    else if modBy 2 n == 1 then
        at (n // 2)

    else
        Maybe.map2 (\a b -> (a + b) / 2) (at (n // 2 - 1)) (at (n // 2))
