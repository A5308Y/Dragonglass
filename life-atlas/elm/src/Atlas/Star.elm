module Atlas.Star exposing (Spot(..), label, middle, neutral, outer, point, rays, spotAt, strongest)

{-| Stavemann's "Gefühlsstern": eight feelings as rays around indifference. The further out on a ray, the stronger
the feeling, from 1 to 10. The names stay German, as in the original; stored in lower case like every feeling.

Positions are in the star's own units: the middle is ( 0, 0 ), y grows downwards.

-}


{-| Clockwise from the top. Neighbours are the original's; it is turned so that the longest name has a full line of
its own, at the bottom.
-}
rays : List String
rays =
    [ "trauer", "scham", "freude", "zuneigung", "niedergeschlagenheit", "abneigung", "ärger", "angst" ]


{-| The middle: nothing much is going on. It goes with no other feeling and has no strength.
-}
neutral : String
neutral =
    "gleichgültigkeit"


strongest : Int
strongest =
    10


{-| The radius of the middle, where the rays start.
-}
middle : Float
middle =
    22


{-| Where the rays end.
-}
outer : Float
outer =
    102


type Spot
    = Middle
    | Ray String Int
      -- On a ray's name, beyond its end: which feeling, but not how strong.
    | Name String


spotAt : Float -> Float -> Spot
spotAt x y =
    let
        distance =
            sqrt (x * x + y * y)

        -- Clockwise from the top, in eighths of a turn.
        eighth =
            modBy 8 (round (atan2 x -y / (pi / 4)))

        strength =
            ceiling ((distance - middle) / (outer - middle) * toFloat strongest)
    in
    case ( distance <= middle, List.head (List.drop eighth rays) ) of
        ( False, Just name ) ->
            -- A finger's width beyond the end still means the end.
            if distance <= outer + 6 then
                Ray name (clamp 1 strongest strength)

            else
                Name name

        _ ->
            Middle


{-| A point at a distance from the middle; the angle is in eighths of a turn, clockwise from the top.
-}
point : Float -> Float -> ( Float, Float )
point eighth distance =
    ( distance * sin (eighth * pi / 4), -distance * cos (eighth * pi / 4) )


{-| German nouns take a capital; other words (from before the star) stay as they are.
-}
label : String -> String
label name =
    if name == neutral || List.member name rays then
        String.toUpper (String.left 1 name) ++ String.dropLeft 1 name

    else
        name
