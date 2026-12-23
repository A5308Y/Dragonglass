module Gtd.Keys exposing (Key(..), dropUntil, focusShown, onRowKey, onSearchKey)

{-| What the boards share to work from the keyboard: keys on a card or row, on the search above
them, and moving the focus to one that is really on screen.
-}

import Browser.Dom
import Html
import Html.Events
import Json.Decode as Decode
import Kit.Ui as Ui exposing (Key(..))
import Task exposing (Task)


{-| `Kit.Ui.Key` has no left and right.
-}
type Key
    = ArrowLeft
    | ArrowRight
    | Plain Ui.Key


{-| Keys pressed on the row with this id itself; a key on its menu or a link in it is theirs, and
one with ⌘, Ctrl or ⌥ is Obsidian's. The arrows and Space would scroll the list as well, and "/"
would be typed into the search it leads to.
-}
onRowKey : String -> (Key -> msg) -> Html.Attribute msg
onRowKey rowId toMessage =
    let
        decodeKey =
            Decode.field "key" Decode.string
                |> Decode.andThen
                    (\raw ->
                        case raw of
                            "ArrowLeft" ->
                                Decode.succeed ( ArrowLeft, True )

                            "ArrowRight" ->
                                Decode.succeed ( ArrowRight, True )

                            _ ->
                                Ui.keyDecoder
                                    |> Decode.map (\key -> ( Plain key, List.member key [ ArrowDown, ArrowUp, Character "/", Character " " ] ))
                    )

        chord =
            Decode.map3 (\ctrl meta alt -> ctrl || meta || alt)
                (Decode.field "ctrlKey" Decode.bool)
                (Decode.field "metaKey" Decode.bool)
                (Decode.field "altKey" Decode.bool)
    in
    Html.Events.preventDefaultOn "keydown"
        (Decode.map2 Tuple.pair (Decode.at [ "target", "id" ] Decode.string) chord
            |> Decode.andThen
                (\( targetId, held ) ->
                    if targetId == rowId && not held then
                        Decode.map (Tuple.mapFirst toMessage) decodeKey

                    else
                        Decode.fail "key on a child of the row, or a chord"
                )
        )


{-| Out of the search and into what it found, with ↓, Enter or Escape.
-}
onSearchKey : msg -> Html.Attribute msg
onSearchKey message =
    Html.Events.preventDefaultOn "keydown"
        (Ui.keyDecoder
            |> Decode.andThen
                (\key ->
                    if List.member key [ ArrowDown, Enter, Escape ] then
                        Decode.succeed ( message, key /= Escape )

                    else
                        Decode.fail "typing"
                )
        )


{-| Focuses the first of these elements that is on screen: one in a folded list, or drawn twice
for two layouts, is in the page without a size.
-}
focusShown : List String -> Task Browser.Dom.Error ()
focusShown ids =
    case ids of
        [] ->
            Task.succeed ()

        first :: rest ->
            Browser.Dom.getElement first
                |> Task.map (\found -> found.element.width > 0)
                |> Task.onError (\_ -> Task.succeed False)
                |> Task.andThen
                    (\shown ->
                        if shown then
                            Browser.Dom.focus first

                        else
                            focusShown rest
                    )


{-| What comes after the wanted value.
-}
dropUntil : a -> List a -> List a
dropUntil wanted values =
    case values of
        [] ->
            []

        first :: rest ->
            if first == wanted then
                rest

            else
                dropUntil wanted rest
