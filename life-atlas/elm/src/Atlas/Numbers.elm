module Atlas.Numbers exposing (duration, median, signedDuration)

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


{-| Minutes as "6 h 31 min", or "45 min" under an hour.
-}
duration : Float -> String
duration minutes =
    let
        total =
            round (abs minutes)

        sign =
            if minutes < 0 && total > 0 then
                "−"

            else
                ""
    in
    if total < 60 then
        sign ++ String.fromInt total ++ " min"

    else
        sign ++ String.fromInt (total // 60) ++ " h " ++ String.padLeft 2 '0' (String.fromInt (modBy 60 total)) ++ " min"


{-| A difference in minutes, always with its sign: "+23 min", "−1 h 05 min".
-}
signedDuration : Float -> String
signedDuration minutes =
    if round minutes > 0 then
        "+" ++ duration minutes

    else
        duration minutes
