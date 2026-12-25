port module MoodDialog exposing (main)

{-| Say how you feel right now: a tap from 1 to 5, the feelings on a star (`Atlas.Star`), a note if there is
something to say. Runs inside an Obsidian modal; the host saves the check-in and sends the updated list back.
-}

import Atlas.CheckIns as CheckIns
import Atlas.Moods as Moods exposing (Feeling, Mood)
import Atlas.Star as Star
import Atlas.Tags as Tags
import Atlas.Zone as Zone exposing (Zone)
import Browser
import Html exposing (Html, button, div, form, input, span, text)
import Html.Attributes exposing (attribute, class, classList, disabled, id, placeholder, type_, value)
import Html.Events exposing (on, onBlur, onClick, onFocus, onInput, onSubmit)
import Json.Decode as D
import Json.Encode as E
import Kit.Ui as Ui
import Svg exposing (Svg)
import Svg.Attributes as SA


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
    , feelings : List Feeling

    -- The feeling the keyboard is on.
    , focused : Maybe String
    , note : String
    , now : Int
    , zone : Zone
    , moods : List Mood
    , problem : Maybe String
    , saving : Bool
    }


type Msg
    = SetMood Int
    | SetFeeling String Int
    | TapName String
    | TapMiddle
    | TakeOff String
    | Focused (Maybe String)
    | SetNote String
    | Submit
    | Delete String
    | FromHost D.Value


init : D.Value -> ( Model, Cmd Msg )
init flags =
    let
        model now zone moods =
            { mood = Nothing, feelings = [], focused = Nothing, note = "", now = now, zone = zone, moods = moods, problem = Nothing, saving = False }

        decoder =
            D.map3 model
                (D.field "now" D.int)
                (D.field "zone" Zone.decoder)
                (D.field "moods" (D.list Moods.decoder))
    in
    case D.decodeValue decoder flags of
        Ok ready ->
            ( ready, Cmd.none )

        Err err ->
            -- Only reachable through a host bug; show it rather than a blank dialog.
            let
                blank =
                    model 0 (Zone.fromEras []) []
            in
            ( { blank | problem = Just (D.errorToString err) }, Cmd.none )


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        SetMood mood ->
            ( { model | mood = Just mood, problem = Nothing }, Cmd.none )

        SetFeeling name strength ->
            ( setFeeling name strength model, Cmd.none )

        TapName name ->
            -- A name says nothing about how strong, so it starts in the middle of the ray.
            ( if strengthOf name model == 0 then
                setFeeling name (Star.strongest // 2) model

              else
                model
            , Cmd.none
            )

        TapMiddle ->
            ( { model
                | feelings =
                    if isNeutral model then
                        []

                    else
                        [ { name = Star.neutral, strength = Nothing } ]
              }
            , Cmd.none
            )

        TakeOff name ->
            ( { model | feelings = List.filter (\f -> f.name /= name) model.feelings }, Cmd.none )

        Focused name ->
            ( { model | focused = name }, Cmd.none )

        SetNote note ->
            ( { model | note = note }, Cmd.none )

        Submit ->
            case ( model.mood, model.saving ) of
                ( Just mood, False ) ->
                    ( { model | saving = True, problem = Nothing }
                    , moodDialogOut (E.object [ ( "save", Moods.encodeDraft { mood = mood, feelings = model.feelings, note = String.trim model.note } ) ])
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


{-| A strength of 0 takes the feeling off. A feeling keeps its place while it is adjusted.
-}
setFeeling : String -> Int -> Model -> Model
setFeeling name strength model =
    let
        others =
            List.filter (\f -> f.name /= Star.neutral) model.feelings

        feeling =
            { name = name, strength = Just strength }
    in
    { model
        | feelings =
            if strength <= 0 then
                List.filter (\f -> f.name /= name) others

            else if List.any (\f -> f.name == name) others then
                List.map
                    (\f ->
                        if f.name == name then
                            feeling

                        else
                            f
                    )
                    others

            else
                others ++ [ feeling ]
    }


strengthOf : String -> Model -> Int
strengthOf name model =
    List.filter (\f -> f.name == name) model.feelings |> List.head |> Maybe.andThen .strength |> Maybe.withDefault 0


isNeutral : Model -> Bool
isNeutral model =
    List.any (\f -> f.name == Star.neutral) model.feelings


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
            , star model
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


{-| A tap on the picture sets feeling and strength at once. For the keyboard and for screen readers there is a slider
for each ray, out of sight, and a button for the middle.
-}
star : Model -> Html Msg
star model =
    div [ class "atlas-star" ]
        [ div [ class "atlas-star-face", on "click" tapDecoder ]
            [ Svg.svg
                [ SA.viewBox (String.join " " (List.map String.fromFloat [ -viewWidth / 2, -viewHeight / 2, viewWidth, viewHeight ]))
                , attribute "aria-hidden" "true"
                ]
                (List.concat (List.indexedMap (ray model) Star.rays) ++ centre (isNeutral model))
            ]
        , div [ class "atlas-star-keys", attribute "role" "group", attribute "aria-label" "Feelings, from 0 (not there) to 10 (strongest)" ]
            (List.map (slider model) Star.rays
                ++ [ button [ type_ "button", attribute "aria-pressed" (Ui.boolAttribute (isNeutral model)), onClick TapMiddle, onFocus (Focused (Just Star.neutral)), onBlur (Focused Nothing) ]
                        [ text (Star.label Star.neutral) ]
                   ]
            )
        , picked model
        ]


viewWidth : Float
viewWidth =
    320


viewHeight : Float
viewHeight =
    252


{-| Where on the star a tap was. The picture lets clicks through, so the offset is from the face itself.
-}
tapDecoder : D.Decoder Msg
tapDecoder =
    D.map3
        (\x y width ->
            let
                units offset =
                    offset * viewWidth / max 1 width
            in
            case Star.spotAt (units x - viewWidth / 2) (units y - viewHeight / 2) of
                Star.Middle ->
                    TapMiddle

                Star.Ray name strength ->
                    SetFeeling name strength

                Star.Name name ->
                    TapName name
        )
        (D.field "offsetX" D.float)
        (D.field "offsetY" D.float)
        (D.at [ "currentTarget", "clientWidth" ] D.float)


ray : Model -> Int -> String -> List (Svg Msg)
ray model index name =
    let
        strength =
            strengthOf name model

        eighth =
            toFloat index

        ( labelX, labelY ) =
            Star.point eighth (Star.outer + 9)

        reach =
            Star.middle + (Star.outer - Star.middle) * toFloat strength / toFloat Star.strongest
    in
    [ Svg.g [ SA.class ("atlas-star-ray atlas-star-" ++ String.fromInt (index + 1)) ]
        [ Svg.path [ SA.d (wedge eighth Star.outer), SA.class "atlas-star-track" ] []
        , if strength > 0 then
            Svg.path [ SA.d (wedge eighth reach), SA.class "atlas-star-fill" ] []

          else
            Svg.text ""
        , Svg.text_
            [ SA.x (String.fromFloat labelX)
            , SA.y (String.fromFloat (labelY + 4 - 4 * cos (eighth * pi / 4)))
            , SA.textAnchor
                (if abs labelX < 1 then
                    "middle"

                 else if labelX > 0 then
                    "start"

                 else
                    "end"
                )
            , SA.class
                (String.join " "
                    ("atlas-star-name"
                        :: List.filterMap identity
                            [ flag "is-active" (strength > 0)
                            , flag "is-focused" (model.focused == Just name)
                            ]
                    )
                )
            ]
            [ Svg.text (Star.label name) ]
        ]
    ]


flag : String -> Bool -> Maybe String
flag name on_ =
    if on_ then
        Just name

    else
        Nothing


{-| A slice of a ring, from just outside the middle to `reach`.
-}
wedge : Float -> Float -> String
wedge eighth reach =
    let
        from =
            Star.middle + 3

        end =
            max (from + 2) reach

        at angle distance =
            let
                ( x, y ) =
                    Star.point (eighth + angle) distance
            in
            String.fromFloat x ++ " " ++ String.fromFloat y

        arc distance sweep target =
            "A" ++ String.fromFloat distance ++ " " ++ String.fromFloat distance ++ " 0 0 " ++ sweep ++ " " ++ target

        half =
            0.42
    in
    String.join " "
        [ "M" ++ at -half from
        , "L" ++ at -half end
        , arc end "1" (at half end)
        , "L" ++ at half from
        , arc from "0" (at -half from)
        , "Z"
        ]


centre : Bool -> List (Svg Msg)
centre pressed =
    [ Svg.circle
        [ SA.r (String.fromFloat (Star.middle - 3))
        , SA.class
            (if pressed then
                "atlas-star-middle is-active"

             else
                "atlas-star-middle"
            )
        ]
        []
    ]


slider : Model -> String -> Html Msg
slider model name =
    input
        [ type_ "range"
        , Html.Attributes.min "0"
        , Html.Attributes.max (String.fromInt Star.strongest)
        , attribute "aria-label" (Star.label name)
        , value (String.fromInt (strengthOf name model))
        , onInput (String.toInt >> Maybe.withDefault 0 >> SetFeeling name)
        , onFocus (Focused (Just name))
        , onBlur (Focused Nothing)
        ]
        []


{-| What is on the star so far; a tap takes one off again. Until there is something, how it works.
-}
picked : Model -> Html Msg
picked model =
    div [ class "atlas-star-picked" ]
        (if List.isEmpty model.feelings then
            [ span [ class "atlas-star-hint" ] [ text "Further out is stronger. Tap the middle if nothing much is going on." ] ]

         else
            List.map
                (\feeling ->
                    button
                        [ type_ "button"
                        , class "atlas-mood-pill"
                        , onClick (TakeOff feeling.name)
                        ]
                        [ text (Moods.describe [ feeling ])
                        , span [ attribute "aria-hidden" "true" ] [ text "×" ]
                        , Ui.srOnly ", remove"
                        ]
                )
                model.feelings
        )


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
            , case List.filter (not << String.isEmpty) [ Moods.describe m.feelings, m.note ] of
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
