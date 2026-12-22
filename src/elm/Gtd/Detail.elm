module Gtd.Detail exposing
    ( Detail(..)
    , all
    , decoder
    , isMissing
    , label
    , without
    )

{-| The details an Action can lack, which the board can list Actions by. `ACTION_DETAILS` and
`actionLacks` in `src/domain/missing-details.ts` have the same ones: change both together.
-}

import Gtd.Data exposing (Action)
import Json.Decode as Decode exposing (Decoder)


type Detail
    = Energy
    | Mode
    | Estimate


all : List Detail
all =
    [ Energy, Mode, Estimate ]


isMissing : Detail -> Action -> Bool
isMissing detail action =
    case detail of
        Energy ->
            action.energy == Nothing

        Mode ->
            action.mode == Nothing

        Estimate ->
            action.estimate == Nothing


label : Detail -> String
label detail =
    case detail of
        Energy ->
            "Energy level"

        Mode ->
            "Mode"

        Estimate ->
            "Estimate"


{-| As it ends "3 Next Actions without …".
-}
without : Detail -> String
without detail =
    case detail of
        Energy ->
            "an energy level"

        Mode ->
            "a mode"

        Estimate ->
            "an estimate"


decoder : Decoder Detail
decoder =
    Decode.string
        |> Decode.andThen
            (\raw ->
                case raw of
                    "energy" ->
                        Decode.succeed Energy

                    "mode" ->
                        Decode.succeed Mode

                    "estimate" ->
                        Decode.succeed Estimate

                    _ ->
                        Decode.fail ("Unknown detail: " ++ raw)
            )
