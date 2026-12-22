module Gtd.Energy exposing
    ( Energy(..)
    , all
    , badge
    , decoder
    , fromKey
    , key
    , label
    , symbol
    , unlessNormal
    , withSymbol
    )

{-| How much energy an Action takes. Normal is a level of its own, so that an Action nobody has
judged yet can be told from one that takes normal energy; filters, columns and suggestions
treat the two alike (`unlessNormal`).
-}

import Html exposing (Html, span, text)
import Html.Attributes exposing (attribute, class)
import Json.Decode as Decode exposing (Decoder)


type Energy
    = Low
    | Normal
    | High


all : List Energy
all =
    [ Low, Normal, High ]


key : Energy -> String
key energy =
    case energy of
        Low ->
            "low"

        -- `ENERGY_LEVELS` in `src/domain/types.ts` says why it isn't stored as "normal".
        Normal ->
            "medium"

        High ->
            "high"


label : Energy -> String
label energy =
    case energy of
        Low ->
            "Low"

        Normal ->
            "Normal"

        High ->
            "High"


{-| One emoji per level that reads on its own: an empty battery, a full one and a lightning bolt.
-}
symbol : Energy -> String
symbol energy =
    case energy of
        Low ->
            "🪫"

        Normal ->
            "🔋"

        High ->
            "⚡"


{-| The symbol and the name, as menus and choices show a level.
-}
withSymbol : Energy -> String
withSymbol energy =
    symbol energy ++ " " ++ label energy


{-| The level where it is out of the ordinary; normal energy is the same whether chosen or left out.
-}
unlessNormal : Maybe Energy -> Maybe Energy
unlessNormal energy =
    if energy == Just Normal then
        Nothing

    else
        energy


fromKey : String -> Maybe Energy
fromKey raw =
    List.filter (\energy -> key energy == raw) all |> List.head


{-| The symbol shown on an Action card, named for screen readers; nothing for normal energy.
-}
badge : Energy -> Html msg
badge energy =
    if energy == Normal then
        text ""

    else
        span [ class ("dg-energy dg-energy-" ++ key energy) ]
            [ span [ attribute "aria-hidden" "true" ] [ text (symbol energy) ]

            -- `Gtd.Ui.srOnly`, which this module cannot import: `Gtd.Ui` depends on `Gtd.Data`.
            , span [ class "dg-sr-only" ] [ text (label energy ++ " energy") ]
            ]


decoder : Decoder Energy
decoder =
    Decode.string
        |> Decode.andThen
            (\raw ->
                case fromKey raw of
                    Just energy ->
                        Decode.succeed energy

                    Nothing ->
                        Decode.fail ("Unknown energy: " ++ raw)
            )
