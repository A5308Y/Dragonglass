module Atlas.Words exposing (Cloud, cloud, common)

{-| The word cloud beside the star: what the eight rays have no name for, such as being calm, proud or stressed. A word
is a feeling without a strength, stored in lower case like every feeling, and German as the star is.

A word is the larger the more often it was picked lately, but every word keeps its place, so it is found again.

-}

import Atlas.Star as Star
import Dict exposing (Dict)


{-| The words that are always there: first what feels good, since the star has only two rays for that, then what
weighs. Stored check-ins and the game suggestions know them by these names: add words, but don't rename any.
-}
common : List String
common =
    [ "begeistert"
    , "stolz"
    , "neugierig"
    , "motiviert"
    , "inspiriert"
    , "dankbar"
    , "zufrieden"
    , "ruhig"
    , "entspannt"
    , "erleichtert"
    , "geborgen"
    , "verbunden"
    , "hoffnungsvoll"
    , "gestresst"
    , "überfordert"
    , "angespannt"
    , "ungeduldig"
    , "genervt"
    , "frustriert"
    , "erschöpft"
    , "antriebslos"
    , "gelangweilt"
    , "einsam"
    , "enttäuscht"
    ]


{-| How many of the person's own words stand in the cloud, so that it stays a cloud.
-}
ownWords : Int
ownWords =
    12


{-| The size is 1 to 4.
-}
type alias Cloud =
    List { word : String, size : Int }


{-| The common words, then the person's own ones in alphabetical order: those used most lately, and in any case those of
the check-in being made (`picked`). `used` counts how often each feeling was in a recent check-in.
-}
cloud : Dict String Int -> List String -> Cloud
cloud used picked =
    let
        isOwn word =
            not (List.member word common || List.member word Star.rays || word == Star.neutral)

        lately =
            Dict.toList used
                |> List.filter (Tuple.first >> isOwn)
                |> List.sortBy (\( word, count ) -> ( -count, word ))
                |> List.map Tuple.first
                |> List.take ownWords

        new =
            List.filter (\word -> isOwn word && not (List.member word lately)) picked

        words =
            common ++ List.sort (lately ++ new)

        countOf word =
            Dict.get word used |> Maybe.withDefault 0

        most =
            List.map countOf words |> List.maximum |> Maybe.withDefault 0
    in
    List.map (\word -> { word = word, size = sizeOf most (countOf word) }) words


{-| Against the word picked most, but no word grows by more than a step with each time it is picked.
-}
sizeOf : Int -> Int -> Int
sizeOf most count =
    min (count + 1) (1 + ceiling (3 * toFloat count / toFloat (max 1 most)))
