port module MoodDialog exposing (main)

{-| Say how you feel right now: a tap from 1 to 5, pills for the words that fit, a note if there is something to say. Runs
inside an Obsidian modal; the host saves the check-in and sends the updated list back.
-}

import Atlas.CheckIns as CheckIns
import Atlas.Moods as Moods exposing (Mood)
import Atlas.Tags as Tags
import Atlas.Zone as Zone exposing (Zone)
import Browser
import Html exposing (Html, button, div, form, input, span, text)
import Html.Attributes exposing (attribute, class, classList, disabled, id, placeholder, type_, value)
import Html.Events exposing (onClick, onInput, onSubmit)
import Json.Decode as D
import Json.Encode as E
import Kit.Ui as Ui


port moodDialogOut : E.Value -> Cmd msg


port moodDialogIn : (D.Value -> msg) -> Sub msg


main : Program D.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , view = view
        , subscriptions = \_ -> moodDialogIn FromHost
        }


type alias Model =
    { mood : Maybe Int
    , feelings : List String

    -- The words to offer.
    , words : List String
    , note : String
    , now : Int
    , zone : Zone
    , moods : List Mood
    , problem : Maybe String
    , saving : Bool
    }


type Msg
    = SetMood Int
    | Toggle String
    | SetNote String
    | Submit
    | Delete String
    | FromHost D.Value


init : D.Value -> ( Model, Cmd Msg )
init flags =
    let
        model now zone moods words =
            { mood = Nothing, feelings = [], words = Moods.distinct words, note = "", now = now, zone = zone, moods = moods, problem = Nothing, saving = False }

        decoder =
            D.map4 model
                (D.field "now" D.int)
                (D.field "zone" Zone.decoder)
                (D.field "moods" (D.list Moods.decoder))
                (D.field "words" (D.list (D.map Tags.normalizeType D.string)))
    in
    case D.decodeValue decoder flags of
        Ok ready ->
            ( ready, Cmd.none )

        Err err ->
            -- Only reachable through a host bug; show it rather than a blank dialog.
            let
                blank =
                    model 0 (Zone.fromEras []) [] []
            in
            ( { blank | problem = Just (D.errorToString err) }, Cmd.none )


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        SetMood mood ->
            ( { model | mood = Just mood, problem = Nothing }, Cmd.none )

        Toggle word ->
            ( { model
                | feelings =
                    if List.member word model.feelings then
                        List.filter ((/=) word) model.feelings

                    else
                        model.feelings ++ [ word ]
              }
            , Cmd.none
            )

        SetNote note ->
            ( { model | note = note }, Cmd.none )

        Submit ->
            case ( model.mood, model.saving ) of
                ( Just mood, False ) ->
                    ( { model | saving = True, problem = Nothing }
                    , moodDialogOut (E.object [ ( "save", E.object [ ( "mood", E.int mood ), ( "feelings", E.list E.string model.feelings ), ( "note", E.string (String.trim model.note) ) ] ) ])
                    )

                ( Nothing, _ ) ->
                    ( { model | problem = Just "Pick a number first." }, Cmd.none )

                ( Just _, True ) ->
                    ( model, Cmd.none )

        Delete moodId ->
            ( { model | problem = Nothing }, moodDialogOut (E.object [ ( "remove", E.string moodId ) ]) )

        FromHost value ->
            case D.decodeValue hostDecoder value of
                Ok (MoodsChanged moods) ->
                    ( { model | moods = moods }, Cmd.none )

                Ok (Failed problem) ->
                    ( { model | saving = False, problem = Just problem }, Cmd.none )

                Err _ ->
                    ( model, Cmd.none )


type FromHost
    = MoodsChanged (List Mood)
    | Failed String


hostDecoder : D.Decoder FromHost
hostDecoder =
    D.oneOf
        [ D.field "moods" (D.list Moods.decoder) |> D.map MoodsChanged
        , D.field "error" D.string |> D.map Failed
        ]



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "atlas-mood-dialog" ]
        [ form [ onSubmit Submit ]
            [ div [ class "atlas-mood-scale", attribute "role" "group", attribute "aria-labelledby" "atlas-mood-label" ]
                (span [ id "atlas-mood-label", class "atlas-mood-ends" ]
                    [ Ui.srOnly "Mood from 1, "
                    , span [] [ text "low" ]
                    , Ui.srOnly ", to 5, "
                    , span [] [ text "good" ]
                    ]
                    :: List.map (moodButton model.mood) (List.range 1 5)
                )
            , pills model
            , Ui.labelled "Note"
                (input [ type_ "text", placeholder "Note (optional)", value model.note, onInput SetNote ] [])
            , case model.problem of
                Just problem ->
                    div [ class "atlas-mood-problem", attribute "role" "alert" ] [ text problem ]

                Nothing ->
                    text ""
            , div [ class "atlas-modal-actions" ]
                [ button [ type_ "submit", class "mod-cta", disabled (model.saving || model.mood == Nothing) ] [ text "Save" ] ]
            ]
        , today model
        ]


moodButton : Maybe Int -> Int -> Html Msg
moodButton chosen amount =
    let
        pressed =
            chosen == Just amount
    in
    button
        [ type_ "button"
        , classList [ ( "atlas-mood-choice", True ), ( "is-active", pressed ) ]
        , attribute "aria-pressed" (Ui.boolAttribute pressed)
        , onClick (SetMood amount)
        ]
        [ text (String.fromInt amount) ]


{-| Any number of them, in the order the settings give.
-}
pills : Model -> Html Msg
pills model =
    let
        pill word =
            let
                pressed =
                    List.member word model.feelings
            in
            button
                [ type_ "button"
                , classList [ ( "atlas-mood-pill", True ), ( "is-active", pressed ) ]
                , attribute "aria-pressed" (Ui.boolAttribute pressed)
                , onClick (Toggle word)
                ]
                [ text (Moods.capitalize word) ]
    in
    if List.isEmpty model.words then
        text ""

    else
        div [ class "atlas-mood-pills", attribute "role" "group", attribute "aria-labelledby" "atlas-mood-pills-label" ]
            (span [ id "atlas-mood-pills-label" ] [ Ui.srOnly "Feelings" ] :: List.map pill model.words)


{-| What was already checked in today, newest first, so a slip can be taken back.
-}
today : Model -> Html Msg
today model =
    let
        dayOf =
            CheckIns.dayOf model.zone
    in
    case List.filter (\m -> dayOf m.time == dayOf model.now) (Moods.live model.moods) of
        [] ->
            text ""

        moods ->
            div []
                [ Html.h6 [] [ text "Today" ]
                , div [ class "atlas-tag-list" ] (List.map (moodRow model.zone) (List.reverse moods))
                ]


moodRow : Zone -> Mood -> Html Msg
moodRow zone m =
    let
        time =
            Tags.clockToString (Tags.clockFromMinutes (Zone.toLocal zone m.time).minutes)
    in
    div [ class "setting-item" ]
        [ div [ class "setting-item-info" ]
            [ div [ class "setting-item-name" ] [ text (time ++ " · " ++ String.fromInt m.mood ++ " of 5") ]
            , case List.filter (not << String.isEmpty) [ Moods.capitalize (String.join ", " m.feelings), m.note ] of
                [] ->
                    text ""

                parts ->
                    div [ class "setting-item-description" ] [ text (String.join " · " parts) ]
            ]
        , div [ class "setting-item-control" ]
            [ button [ type_ "button", class "atlas-quiet-danger", onClick (Delete m.id) ]
                [ text "Delete", Ui.srOnly (" the check-in at " ++ time) ]
            ]
        ]
