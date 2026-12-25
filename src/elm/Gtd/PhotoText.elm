module Gtd.PhotoText exposing (PhotoText(..), known, received, view)

{-| The text in a photo while it is decided on, in the Inbox and in Decide: the button that reads
it, then the text, to correct before it goes where the photo goes. The host keeps it, so every
change is sent there (`PhotoTexts`); reading works on a Mac only (`src/domain/photo-text.ts`).
-}

import Html exposing (Html, button, div, label, p, span, text, textarea)
import Html.Attributes exposing (attribute, class, for, id, rows, value)
import Html.Events exposing (onClick, onInput)
import Json.Decode as Decode


type PhotoText
    = Reading
    | Known String
    | Failed String


{-| What the host kept from before, if anything.
-}
known : String -> Maybe PhotoText
known words =
    if String.isEmpty words then
        Nothing

    else
        Just (Known words)


{-| The host's answer to reading.
-}
received : Result String Decode.Value -> PhotoText
received result =
    case result |> Result.andThen (Decode.decodeValue Decode.string >> Result.mapError (\_ -> "The text couldn't be read.")) of
        Ok words ->
            Known words

        Err problem ->
            Failed problem


{-| `name` tells the fields of several photos on one screen apart. Where photos can't be read, only
a text that is there already shows.
-}
view : { name : String, readable : Bool, read : msg, edit : String -> msg } -> Maybe PhotoText -> Html msg
view config state =
    let
        readButton words =
            if config.readable then
                button [ class "dg-photo-read", onClick config.read ] [ text words ]

            else
                text ""

        fieldId =
            "dg-photo-text-" ++ config.name
    in
    case state of
        Nothing ->
            if config.readable then
                div [ class "dg-photo-status" ] [ readButton "Read text" ]

            else
                text ""

        Just Reading ->
            p [ class "dg-photo-status", attribute "aria-live" "polite" ] [ text "Reading… This can take ten seconds." ]

        Just (Failed problem) ->
            div [ class "dg-photo-status", attribute "aria-live" "polite" ] [ span [] [ text ("⚠ " ++ problem) ], readButton "Try again" ]

        Just (Known words) ->
            div [ class "dg-photo-text" ]
                [ label [ for fieldId ] [ text "Text in the photo" ]
                , textarea [ id fieldId, rows (clamp 3 12 (List.length (String.lines words))), value words, onInput config.edit ] []
                , p [] [ text "Correct it if you like. It is saved once you decide." ]
                ]
