module Gtd.SittingOutcome exposing (SittingOutcome(..), all, decoder, encode, key, label, symbol)

{-| How a Sitting went, as its wrap-up records it.
-}

import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode


type SittingOutcome
    = Achieved
    | Partly
    | Missed


all : List SittingOutcome
all =
    [ Achieved, Partly, Missed ]


key : SittingOutcome -> String
key outcome =
    case outcome of
        Achieved ->
            "achieved"

        Partly ->
            "partly"

        Missed ->
            "missed"


label : SittingOutcome -> String
label outcome =
    case outcome of
        Achieved ->
            "Achieved"

        Partly ->
            "Partly"

        Missed ->
            "Not really"


{-| Shown next to the label, so an outcome never reads by colour alone.
-}
symbol : SittingOutcome -> String
symbol outcome =
    case outcome of
        Achieved ->
            "✓"

        Partly ->
            "◐"

        Missed ->
            "✕"


decoder : Decoder SittingOutcome
decoder =
    Decode.string
        |> Decode.andThen
            (\raw ->
                case List.filter (\candidate -> key candidate == raw) all of
                    found :: _ ->
                        Decode.succeed found

                    [] ->
                        Decode.fail ("Unknown Sitting outcome: " ++ raw)
            )


encode : SittingOutcome -> Encode.Value
encode =
    key >> Encode.string
