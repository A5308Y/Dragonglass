port module CheckInDialog exposing (main)

{-| The one check-in: mood and stress, the feelings on Stavemann's star (`Atlas.Star`) and in a word cloud
(`Atlas.Words`), energy and tiredness, the body, and a note. It opens the same way from the ribbon, from Life Atlas's timeline and from "What to do next?". Nothing has
to be answered: one tap and Save is a whole check-in. Runs inside an Obsidian modal; the host saves it.
-}

import Atlas.Moods as Moods exposing (Feeling)
import Atlas.Star as Star
import Atlas.Tags as Tags
import Atlas.Words as Words
import Browser
import Dict exposing (Dict)
import Html exposing (Html, button, details, div, form, input, span, summary, text)
import Html.Attributes exposing (attribute, class, classList, disabled, id, placeholder, type_, value)
import Html.Events exposing (on, onBlur, onClick, onFocus, onInput, onSubmit, preventDefaultOn)
import Json.Decode as D
import Json.Encode as E
import Kit.Ui as Ui
import Svg exposing (Svg)
import Svg.Attributes as SA


port checkInDialogToHost : E.Value -> Cmd msg


port checkInDialogFromHost : (D.Value -> msg) -> Sub msg


main : Program D.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , view = view
        , subscriptions = \_ -> checkInDialogFromHost FromHost
        }


{-| The answers from 1 to 5; `Nothing` is not answered.
-}
type alias Scales =
    { mood : Maybe Int, energy : Maybe Int, tiredness : Maybe Int, stress : Maybe Int }


type alias Model =
    { scales : Scales
    , feelings : List Feeling

    -- How often each feeling was in a recent check-in, for the size of the words.
    , used : Dict String Int

    -- A word of one's own, while it is typed.
    , draft : String

    -- The feeling the keyboard is on.
    , focused : Maybe String
    , hungry : Bool
    , thirsty : Bool
    , restless : Bool
    , note : String
    , away : List String
    , today : List Earlier
    , flags : Flags
    , problem : Maybe String
    , saving : Bool
    }


type alias Flags =
    { -- Whether to ask what kept the person away from "What to do next?".
      away : Bool

    -- Whether ChatGPT will get the answers for its picks.
    , chatGptReads : Bool
    }


{-| A check-in from today.
-}
type alias Earlier =
    { id : String, time : String, scales : Scales, feelings : List Feeling, note : String }


type Scale
    = Mood
    | Energy
    | Tiredness
    | Stress


type Body
    = Hungry
    | Thirsty
    | Restless


type Msg
    = SetScale Scale Int
    | SetFeeling String Int
    | TapName String
    | TapMiddle
    | TakeOff String
    | FlipWord String
    | SetDraft String
    | AddDraft
    | Focused (Maybe String)
    | Flip Body
    | FlipAway String
    | SetNote String
    | Submit
    | Delete String
    | FromHost D.Value


init : D.Value -> ( Model, Cmd Msg )
init flags =
    let
        model today used given =
            { scales = { mood = Nothing, energy = Nothing, tiredness = Nothing, stress = Nothing }
            , feelings = []
            , used = used
            , draft = ""
            , focused = Nothing
            , hungry = False
            , thirsty = False
            , restless = False
            , note = ""
            , away = []
            , today = today
            , flags = given
            , problem = Nothing
            , saving = False
            }

        decoder =
            D.map3 model
                (D.field "today" (D.list earlierDecoder))
                usedDecoder
                (D.map2 Flags (D.field "away" D.bool) (D.field "chatGptReads" D.bool))
    in
    case D.decodeValue decoder flags of
        Ok ready ->
            ( ready, Cmd.none )

        Err err ->
            -- Only reachable through a host bug; show it rather than a blank dialog.
            let
                blank =
                    model [] Dict.empty { away = False, chatGptReads = False }
            in
            ( { blank | problem = Just (D.errorToString err) }, Cmd.none )


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        SetScale scale amount ->
            ( { model | scales = setScale scale amount model.scales }, Cmd.none )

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
                    -- Goes with no ray, but words can stand beside it.
                    if isNeutral model then
                        wordsOf model

                    else
                        { name = Star.neutral, strength = Nothing } :: wordsOf model
              }
            , Cmd.none
            )

        TakeOff name ->
            ( { model | feelings = List.filter (\f -> f.name /= name) model.feelings }, Cmd.none )

        FlipWord word ->
            ( if List.any (\f -> f.name == word) model.feelings then
                { model | feelings = List.filter (\f -> f.name /= word) model.feelings }

              else
                addWord word model
            , Cmd.none
            )

        SetDraft draft ->
            ( { model | draft = draft }, Cmd.none )

        AddDraft ->
            ( addDraft model, Cmd.none )

        Focused name ->
            ( { model | focused = name }, Cmd.none )

        Flip Hungry ->
            ( { model | hungry = not model.hungry }, Cmd.none )

        Flip Thirsty ->
            ( { model | thirsty = not model.thirsty }, Cmd.none )

        Flip Restless ->
            ( { model | restless = not model.restless }, Cmd.none )

        FlipAway reason ->
            ( { model
                | away =
                    if List.member reason model.away then
                        List.filter ((/=) reason) model.away

                    else
                        model.away ++ [ reason ]
              }
            , Cmd.none
            )

        SetNote note ->
            ( { model | note = note }, Cmd.none )

        Submit ->
            let
                -- A word still in its field was meant too.
                complete =
                    addDraft model
            in
            if model.saving || saysNothing complete then
                ( model, Cmd.none )

            else
                ( { complete | saving = True, problem = Nothing }, checkInDialogToHost (E.object [ ( "save", encode complete ) ]) )

        Delete checkInId ->
            ( { model | problem = Nothing }, checkInDialogToHost (E.object [ ( "remove", E.string checkInId ) ]) )

        FromHost message ->
            case D.decodeValue hostDecoder message of
                Ok (EntriesChanged today used) ->
                    ( { model | today = today, used = used }, Cmd.none )

                Ok (Failed problem) ->
                    ( { model | saving = False, problem = Just problem }, Cmd.none )

                Err _ ->
                    ( model, Cmd.none )


{-| A second tap on the same number takes the answer back.
-}
setScale : Scale -> Int -> Scales -> Scales
setScale scale amount scales =
    let
        next current =
            if current == Just amount then
                Nothing

            else
                Just amount
    in
    case scale of
        Mood ->
            { scales | mood = next scales.mood }

        Energy ->
            { scales | energy = next scales.energy }

        Tiredness ->
            { scales | tiredness = next scales.tiredness }

        Stress ->
            { scales | stress = next scales.stress }


saysNothing : Model -> Bool
saysNothing model =
    (List.filterMap identity [ model.scales.mood, model.scales.energy, model.scales.tiredness, model.scales.stress ] == [])
        && List.isEmpty model.feelings
        && not (model.hungry || model.thirsty || model.restless)
        && (String.trim model.note == "")
        && List.isEmpty model.away


encode : Model -> E.Value
encode model =
    let
        scale amount =
            Maybe.map E.int amount |> Maybe.withDefault E.null
    in
    E.object
        [ ( "mood", scale model.scales.mood )
        , ( "energy", scale model.scales.energy )
        , ( "tiredness", scale model.scales.tiredness )
        , ( "stress", scale model.scales.stress )
        , ( "feelings", E.list (.name >> E.string) model.feelings )
        , ( "strengths", E.object (List.filterMap (\f -> Maybe.map (E.int >> Tuple.pair f.name) f.strength) model.feelings) )
        , ( "hungry", E.bool model.hungry )
        , ( "thirsty", E.bool model.thirsty )
        , ( "restless", E.bool model.restless )
        , ( "note", E.string (String.trim model.note) )
        , ( "away", E.list E.string model.away )
        ]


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


{-| What is typed becomes a word, or several with commas between them.
-}
addDraft : Model -> Model
addDraft model =
    String.split "," model.draft
        |> List.map Tags.normalizeType
        |> List.filter (not << String.isEmpty)
        |> List.foldl addWord { model | draft = "" }


{-| Typing the name of a ray is the same as tapping it.
-}
addWord : String -> Model -> Model
addWord word model =
    if List.any (\f -> f.name == word) model.feelings then
        model

    else if List.member word Star.rays then
        setFeeling word (Star.strongest // 2) model

    else if word == Star.neutral then
        { model | feelings = { name = word, strength = Nothing } :: wordsOf model }

    else
        { model | feelings = model.feelings ++ [ { name = word, strength = Nothing } ] }


{-| The feelings that aren't on the star.
-}
wordsOf : Model -> List Feeling
wordsOf model =
    List.filter (not << isOnStar) model.feelings


isOnStar : Feeling -> Bool
isOnStar feeling =
    feeling.name == Star.neutral || List.member feeling.name Star.rays


strengthOf : String -> Model -> Int
strengthOf name model =
    List.filter (\f -> f.name == name) model.feelings |> List.head |> Maybe.andThen .strength |> Maybe.withDefault 0


isNeutral : Model -> Bool
isNeutral model =
    List.any (\f -> f.name == Star.neutral) model.feelings


type FromHost
    = EntriesChanged (List Earlier) (Dict String Int)
    | Failed String


hostDecoder : D.Decoder FromHost
hostDecoder =
    D.oneOf
        [ D.map2 EntriesChanged (D.field "today" (D.list earlierDecoder)) usedDecoder
        , D.field "error" D.string |> D.map Failed
        ]


usedDecoder : D.Decoder (Dict String Int)
usedDecoder =
    D.field "used" (D.dict D.int)


earlierDecoder : D.Decoder Earlier
earlierDecoder =
    let
        scale name =
            D.field name (D.nullable D.int)
    in
    D.map5 Earlier
        (D.field "id" D.string)
        (D.field "time" D.string)
        (D.map4 Scales (scale "mood") (scale "energy") (scale "tiredness") (scale "stress"))
        Moods.feelingsDecoder
        (D.field "note" D.string)



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "dg-check-in" ]
        [ form [ onSubmit Submit ]
            [ div [ class "dg-check-in-mood", attribute "role" "group", attribute "aria-labelledby" "dg-check-in-mood" ]
                (span [ id "dg-check-in-mood", class "dg-check-in-ends" ]
                    [ Ui.srOnly "Mood from 1, "
                    , span [] [ text "low" ]
                    , Ui.srOnly ", to 5, "
                    , span [] [ text "good" ]
                    ]
                    :: scaleButtons Mood model.scales.mood
                )
            , scaleRow "stress" "Stress" ( "calm", "tense" ) Stress model.scales.stress
            , star model
            , cloud model
            , scaleRow "energy" "Energy" ( "drained", "full" ) Energy model.scales.energy
            , scaleRow "tiredness" "Tiredness" ( "awake", "tired" ) Tiredness model.scales.tiredness
            , div [ class "dg-check-in-body", attribute "role" "group", attribute "aria-label" "Right now" ]
                [ choice model.hungry (Flip Hungry) "Hungry"
                , choice model.thirsty (Flip Thirsty) "Thirsty"
                , choice model.restless (Flip Restless) "Restless"
                ]
            , if model.flags.away then
                details [ class "dg-check-in-away" ]
                    [ summary [] [ text "If you stayed away, why?" ]
                    , div [ class "dg-check-in-reasons" ]
                        (List.map (\( key, label ) -> choice (List.member key model.away) (FlipAway key) label) awayReasons)
                    ]

              else
                text ""
            , Ui.labelled "Note"
                (input [ type_ "text", class "dg-check-in-note", placeholder "Note (optional)", value model.note, onInput SetNote ] [])
            , Ui.maybeView model.problem (\problem -> div [ class "dg-check-in-problem", attribute "role" "alert" ] [ text problem ])
            , if model.flags.chatGptReads then
                div [ class "dg-check-in-hint" ] [ text "ChatGPT gets these answers for its picks, but not the feelings." ]

              else
                text ""
            , div [ class "dg-modal-actions" ]
                [ button [ type_ "submit", class "mod-cta", disabled (model.saving || saysNothing (addDraft model)) ] [ text "Save" ] ]
            ]
        , todayView model.today
        ]


{-| `AWAY_REASONS` / `AWAY_REASON_TEXT` in `src/domain/check-in.ts`: change both together.
-}
awayReasons : List ( String, String )
awayReasons =
    [ ( "trust", "I don't trust the list" )
    , ( "options", "Too many options" )
    , ( "energy", "Not enough energy" )
    , ( "obligations", "I didn't want to be reminded" )
    , ( "unclear", "Tasks not clear enough" )
    , ( "known", "I already knew what to do" )
    , ( "leisure", "I needed time off" )
    ]


scaleRow : String -> String -> ( String, String ) -> Scale -> Maybe Int -> Html Msg
scaleRow key name ( low, high ) scale current =
    let
        labelId =
            "dg-check-in-" ++ key
    in
    div [ class "dg-check-in-row", attribute "role" "group", attribute "aria-labelledby" labelId ]
        (div [ class "dg-check-in-label", id labelId ]
            [ text name
            , span [ class "dg-check-in-range" ] [ text (low ++ " – " ++ high) ]
            ]
            :: scaleButtons scale current
        )


scaleButtons : Scale -> Maybe Int -> List (Html Msg)
scaleButtons scale current =
    List.map (\amount -> choice (current == Just amount) (SetScale scale amount) (String.fromInt amount)) (List.range 1 5)


choice : Bool -> Msg -> String -> Html Msg
choice pressed msg label =
    button
        [ type_ "button"
        , classList [ ( "dg-check-in-choice", True ), ( "is-active", pressed ) ]
        , attribute "aria-pressed" (Ui.boolAttribute pressed)
        , onClick msg
        ]
        [ text label ]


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


{-| What is on the star so far; a tap takes one off again. Until there is something, how it works. The words aren't
repeated here, since the cloud shows which are picked.
-}
picked : Model -> Html Msg
picked model =
    div [ class "atlas-star-picked" ]
        (if not (List.any isOnStar model.feelings) then
            [ span [ class "atlas-star-hint" ] [ text "Further out is stronger. Tap the middle if nothing much is going on." ] ]

         else
            List.map
                (\feeling ->
                    button
                        [ type_ "button"
                        , class "dg-check-in-picked"
                        , onClick (TakeOff feeling.name)
                        ]
                        [ text (Moods.describe [ feeling ])
                        , span [ attribute "aria-hidden" "true" ] [ text "×" ]
                        , Ui.srOnly ", remove"
                        ]
                )
                (List.filter isOnStar model.feelings)
        )


{-| What the star has no ray for. A tap picks a word or takes it back; a word that isn't there can be typed.
-}
cloud : Model -> Html Msg
cloud model =
    let
        picks =
            List.map .name (wordsOf model)

        word entry =
            button
                [ type_ "button"
                , classList
                    [ ( "dg-check-in-word dg-flat-button is-size-" ++ String.fromInt entry.size, True )
                    , ( "is-active", List.member entry.word picks )
                    ]
                , attribute "aria-pressed" (Ui.boolAttribute (List.member entry.word picks))
                , onClick (FlipWord entry.word)
                ]
                [ text entry.word ]
    in
    div [ class "dg-check-in-words" ]
        [ div [ class "dg-check-in-cloud", attribute "role" "group", attribute "aria-labelledby" "dg-check-in-cloud" ]
            (span [ id "dg-check-in-cloud", class "dg-sr-only" ] [ text "Words for how you feel" ] :: List.map word (Words.cloud model.used picks))
        , div [ class "dg-check-in-own" ]
            [ Ui.labelled "Another word"
                (input [ type_ "text", placeholder "Another word…", value model.draft, onInput SetDraft, onEnter (String.trim model.draft /= "") AddDraft ] [])
            , if String.trim model.draft == "" then
                text ""

              else
                button [ type_ "button", onClick AddDraft ] [ text "Add" ]
            ]
        ]


{-| Enter adds the word instead of saving the check-in. With ⌘ or Ctrl it still saves.
-}
onEnter : Bool -> Msg -> Html.Attribute Msg
onEnter hasWord msg =
    preventDefaultOn "keydown"
        (D.map4 (\key meta ctrl composing -> hasWord && key == "Enter" && not (meta || ctrl || composing))
            (D.field "key" D.string)
            (D.field "metaKey" D.bool)
            (D.field "ctrlKey" D.bool)
            (D.oneOf [ D.field "isComposing" D.bool, D.succeed False ])
            |> D.andThen
                (\ours ->
                    if ours then
                        D.succeed ( msg, True )

                    else
                        D.fail "not ours"
                )
        )


{-| What was already checked in today, newest first, so a slip can be taken back.
-}
todayView : List Earlier -> Html Msg
todayView today =
    if List.isEmpty today then
        text ""

    else
        div []
            [ Html.h6 [] [ text "Today" ]
            , div [ class "atlas-tag-list" ] (List.map earlierRow today)
            ]


earlierRow : Earlier -> Html Msg
earlierRow earlier =
    let
        said name amount =
            Maybe.map (\n -> name ++ " " ++ String.fromInt n) amount

        scales =
            List.filterMap identity
                [ said "Mood" earlier.scales.mood
                , said "Energy" earlier.scales.energy
                , said "Tiredness" earlier.scales.tiredness
                , said "Stress" earlier.scales.stress
                ]
    in
    div [ class "setting-item" ]
        [ div [ class "setting-item-info" ]
            [ div [ class "setting-item-name" ] [ text (String.join " · " (earlier.time :: scales)) ]
            , case List.filter (not << String.isEmpty) [ Moods.describe earlier.feelings, earlier.note ] of
                [] ->
                    text ""

                parts ->
                    div [ class "setting-item-description" ] [ text (String.join " · " parts) ]
            ]
        , div [ class "setting-item-control" ]
            [ button [ type_ "button", class "dg-quiet-danger", onClick (Delete earlier.id) ]
                [ text "Delete", Ui.srOnly (" the check-in at " ++ earlier.time) ]
            ]
        ]
