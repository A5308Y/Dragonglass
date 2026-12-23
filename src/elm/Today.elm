port module Today exposing (main)

{-| Where things stand: whether anything waits for a decision, what is meant for today, what can be
done where, and every other view with what it is for. "Decide now" asks the open decisions one at a
time, each answered with one tap; once they are through, everything has its place and Today says so.
The host finds the decisions (`src/domain/decisions.ts`) and carries them out; this only asks.
-}

import Browser
import Browser.Dom as Dom
import Gtd.Command.Today as Command exposing (Command)
import Gtd.Ui as Ui
import Html exposing (Html, button, div, footer, h2, h3, header, input, li, ol, p, section, span, strong, text, ul)
import Html.Attributes exposing (attribute, class, classList, disabled, id, placeholder, type_, value)
import Html.Events exposing (onClick, onInput)
import Html.Keyed as Keyed
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Kit.Host as Host exposing (Requests)
import Kit.Ui as Ui
import Process
import Task


port todayToHost : Encode.Value -> Cmd msg


port todayFromHost : (Decode.Value -> msg) -> Sub msg



-- STATE FROM THE HOST


type alias Option =
    { choice : String, label : String, hint : String, needsWords : Bool }


type alias Decision =
    { key : String, kind : String, source : String, title : String, words : String, options : List Option }


type alias Entry =
    { id : String, title : String, detail : String }


type alias Fixed =
    { time : String, title : String, when : String }


type alias View =
    { view : String, name : String, about : String, dot : Bool }


type Suggested
    = Gathering
    | NothingFits
    | Suggested { title : String, detail : String, started : Bool }


type alias State =
    { decisions : List Decision
    , minutes : Int
    , putOff : Int
    , note : String
    , log : List ( String, String )
    , canUndo : Bool
    , forToday : List Entry
    , fixed : List Fixed
    , suggestion : Suggested
    , calendarProblem : String
    , contexts : List ( String, Int )
    , review : { done : Int, total : Int }
    , guide : List ( String, List View )
    }



-- MODEL


type Screen
    = Today
    | Decide


{-| The choice that asks for words and a context, while they are given.
-}
type alias Wording =
    { choice : String

    -- A context typed instead of tapped.
    , elsewhere : Maybe String
    , words : String
    }


type alias Model =
    { state : State
    , screen : Screen
    , wording : Maybe Wording
    , draft : String

    -- A new question takes no answer for a moment, so a double tap can't answer two.
    , ready : Bool
    , asked : Int
    , requests : Requests Pending
    , error : Maybe String
    }


type Pending
    = Deciding
    | Capturing
    | Other


type Msg
    = GotHost Decode.Value
    | Show Screen
    | Choose Decision Option
    | SetWords String
    | SetElsewhere String
    | OpenElsewhere
    | BackToChoices
    | Place Decision String
    | Later Decision
    | SetDraft String
    | Capture
    | Send Command
    | Ready Int
    | NoOp


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init, update = update, subscriptions = \_ -> todayFromHost GotHost, view = view }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    let
        model state error =
            { state = state, screen = Today, wording = Nothing, draft = "", ready = True, asked = 0, requests = Host.noRequests, error = error }
    in
    case Decode.decodeValue stateDecoder flags of
        Ok state ->
            ( model state Nothing, Cmd.none )

        Err error ->
            ( model emptyState (Just (Decode.errorToString error)), Cmd.none )


emptyState : State
emptyState =
    { decisions = []
    , minutes = 0
    , putOff = 0
    , note = ""
    , log = []
    , canUndo = False
    , forToday = []
    , fixed = []
    , suggestion = Gathering
    , calendarProblem = ""
    , contexts = []
    , review = { done = 0, total = 0 }
    , guide = []
    }



-- UPDATE


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            receiveHost value model

        Show screen ->
            ( { model | screen = screen, wording = Nothing, error = Nothing, ready = True }
            , focus
                (case screen of
                    Today ->
                        "dg-day-headline"

                    Decide ->
                        "dg-decide-title"
                )
            )

        Choose decision option ->
            if not model.ready then
                ( model, Cmd.none )

            else if option.needsWords then
                ( { model | wording = Just { choice = option.choice, elsewhere = Nothing, words = decision.words }, error = Nothing }
                , focus "dg-decide-words"
                )

            else
                send Deciding (Command.Decide { key = decision.key, choice = option.choice, words = "", context = "" }) model

        SetWords words ->
            ( { model | wording = Maybe.map (\wording -> { wording | words = words }) model.wording }, Cmd.none )

        SetElsewhere place ->
            ( { model | wording = Maybe.map (\wording -> { wording | elsewhere = Just place }) model.wording }, Cmd.none )

        OpenElsewhere ->
            ( { model | wording = Maybe.map (\wording -> { wording | elsewhere = Just "" }) model.wording }, focus "dg-decide-elsewhere" )

        BackToChoices ->
            ( { model | wording = Nothing, error = Nothing }, focus "dg-decide-title" )

        Place decision context ->
            case model.wording of
                Just wording ->
                    if String.isEmpty (String.trim wording.words) then
                        ( { model | error = Just "Say what the next step is." }, focus "dg-decide-words" )

                    else if String.isEmpty (String.trim context) then
                        ( { model | error = Just "Say where you can do it." }, focus "dg-decide-elsewhere" )

                    else if model.ready then
                        send Deciding (Command.Decide { key = decision.key, choice = wording.choice, words = wording.words, context = context }) model

                    else
                        ( model, Cmd.none )

                Nothing ->
                    ( model, Cmd.none )

        Later decision ->
            if model.ready then
                send Deciding (Command.PutOff decision.key) model

            else
                ( model, Cmd.none )

        SetDraft draft ->
            ( { model | draft = draft }, Cmd.none )

        Capture ->
            if String.isEmpty (String.trim model.draft) || List.member Capturing (Host.pending model.requests) then
                ( model, Cmd.none )

            else
                send Capturing (Command.Capture (String.trim model.draft)) model

        Send command ->
            send Other command model

        Ready asked ->
            ( { model | ready = model.ready || asked == model.asked }, Cmd.none )

        NoOp ->
            ( model, Cmd.none )


send : Pending -> Command -> Model -> ( Model, Cmd Msg )
send pending command model =
    let
        ( requestId, requests ) =
            Host.issue pending model.requests
    in
    ( { model | requests = requests, error = Nothing, ready = model.ready && pending /= Deciding }
    , todayToHost (Host.envelope requestId (Command.encode command))
    )


focus : String -> Cmd Msg
focus target =
    Dom.focus target |> Task.attempt (\_ -> NoOp)


type HostEvent
    = StateEvent State
    | Replied Host.Outcome


{-| Nothing here runs on its own, so a closing tab needs nothing stopped.
-}
receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    if Host.isClosing value then
        ( model, Cmd.none )

    else
        case Decode.decodeValue hostEventDecoder value of
            Ok (StateEvent state) ->
                let
                    first =
                        List.head >> Maybe.map .key
                in
                if first state.decisions == first model.state.decisions then
                    ( { model | state = state }, Cmd.none )

                else
                    ( { model | state = state, wording = Nothing, ready = False, asked = model.asked + 1 }
                    , Cmd.batch
                        [ Process.sleep 350 |> Task.perform (\_ -> Ready (model.asked + 1))
                        , if model.screen == Decide then
                            focus "dg-decide-title"

                          else
                            Cmd.none
                        ]
                    )

            Ok (Replied outcome) ->
                let
                    ( pending, requests ) =
                        Host.resolve outcome.requestId model.requests

                    next =
                        { model | requests = requests }
                in
                case outcome.result of
                    Err message ->
                        ( { next | error = Just message, ready = True }, Cmd.none )

                    Ok _ ->
                        if pending == Just Capturing then
                            ( { next | draft = "" }, Cmd.none )

                        else if pending == Just Deciding then
                            -- An answer that leads elsewhere, such as "Open the Project", leaves the question as it was.
                            ( next, Process.sleep 350 |> Task.perform (\_ -> Ready model.asked) )

                        else
                            ( next, Cmd.none )

            Err error ->
                ( { model | error = Just (Decode.errorToString error) }, Cmd.none )



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "dg-view dg-day-view" ]
        (case model.screen of
            Today ->
                [ todayScreen model, captureBar model ]

            Decide ->
                [ decideScreen model ]
        )


errorView : Model -> Html Msg
errorView model =
    Ui.maybeView model.error (\message -> p [ class "dg-error", attribute "role" "alert" ] [ text message ])


todayScreen : Model -> Html Msg
todayScreen model =
    let
        state =
            model.state
    in
    div [ class "dg-day-page" ]
        [ standing state
        , errorView model
        , part "For today" "dg-day-for" state.forToday (ul [ class "dg-day-rows" ] (List.map entryRow state.forToday))
        , part "Fixed today" "dg-day-fixed" state.fixed (ul [ class "dg-day-rows" ] (List.map fixedRow state.fixed))
        , if state.calendarProblem == "" then
            text ""

          else
            p [ class "dg-day-problem" ] [ text ("Google Calendar: " ++ state.calendarProblem) ]
        , suggestionView state.suggestion
        , part "What I can do here" "dg-day-here" state.contexts (div [ class "dg-day-places" ] (List.map placeButton state.contexts))
        , if state.review.total == 0 then
            text ""

          else
            reviewRow state.review
        , section [ class "dg-day-guide", attribute "aria-labelledby" "dg-day-guide" ]
            (h3 [ id "dg-day-guide", class "dg-day-heading" ] [ text "Other views" ] :: List.map guideGroup state.guide)
        ]


standing : State -> Html Msg
standing state =
    let
        count =
            List.length state.decisions

        ( headline, line ) =
            if count > 0 then
                ( if count == 1 then
                    "One thing to decide"

                  else
                    String.fromInt count ++ " things to decide"
                , "About " ++ Ui.plural state.minutes "minute" ++ ". Everything else has its place."
                )

            else if state.putOff > 0 then
                ( "Enough decided for now"
                , if state.putOff == 1 then
                    "One thing you put off asks again tomorrow."

                  else
                    String.fromInt state.putOff ++ " things you put off ask again tomorrow."
                )

            else
                ( "All clear", "Every open thing is decided and has its place." )
    in
    section [ classList [ ( "dg-day-standing", True ), ( "is-clear", count == 0 ) ] ]
        [ h2 [ id "dg-day-headline", attribute "tabindex" "-1" ] [ text headline ]
        , p [] [ text line ]
        , if count > 0 then
            button [ class "mod-cta dg-day-decide", onClick (Show Decide) ] [ text "Decide now" ]

          else
            text ""
        ]


part : String -> String -> List a -> Html Msg -> Html Msg
part title name entries content =
    if List.isEmpty entries then
        text ""

    else
        section [ attribute "aria-labelledby" name ] [ h3 [ id name, class "dg-day-heading" ] [ text title ], content ]


entryRow : Entry -> Html Msg
entryRow entry =
    li [ class "dg-day-row" ]
        [ button [ class "dg-flat-button dg-day-tick", onClick (Send (Command.Finish entry.id)) ]
            [ span [ class "dg-day-box", attribute "aria-hidden" "true" ] [], Ui.srOnly ("Mark “" ++ entry.title ++ "” done") ]
        , button [ class "dg-flat-button dg-day-main", onClick (Send (Command.EditAction entry.id)) ]
            [ span [ class "dg-day-title" ] [ text entry.title ], aboutLine entry.detail ]
        ]


aboutLine : String -> Html Msg
aboutLine line =
    if line == "" then
        text ""

    else
        span [ class "dg-day-about" ] [ text line ]


fixedRow : Fixed -> Html Msg
fixedRow entry =
    li [ class "dg-day-row is-fixed" ]
        [ strong [ class "dg-day-time" ] [ text entry.time ]
        , span [ class "dg-day-title" ] [ text entry.title ]
        , span [ class "dg-day-when" ] [ text entry.when ]
        ]


placeButton : ( String, Int ) -> Html Msg
placeButton ( name, count ) =
    button [ class "dg-day-place", onClick (Send (Command.OpenContext name)) ]
        [ span [ class "dg-day-title" ] [ text name ]
        , span [ class "dg-day-about" ] [ text (Ui.plural count "Action") ]
        ]


{-| The one suggestion "What to do next?" opens on, and the way there.
-}
suggestionView : Suggested -> Html Msg
suggestionView suggested =
    let
        ( title, detail ) =
            case suggested of
                Gathering ->
                    ( "Looking for something that fits…", "" )

                NothingFits ->
                    ( "Nothing to suggest right now", "Say how you are, and look again" )

                Suggested suggestion ->
                    ( suggestion.title
                    , if suggestion.started then
                        "Started, " ++ suggestion.detail

                      else
                        suggestion.detail
                    )
    in
    section [ attribute "aria-labelledby" "dg-day-now" ]
        [ h3 [ id "dg-day-now", class "dg-day-heading" ] [ text "What to do next?" ]
        , button [ class "dg-flat-button dg-day-link", onClick (Send Command.OpenSuggestion) ]
            [ span [ class "dg-day-title" ] [ text title ], aboutLine detail, arrow ]
        ]


reviewRow : { done : Int, total : Int } -> Html Msg
reviewRow review =
    section [ attribute "aria-labelledby" "dg-day-review" ]
        [ h3 [ id "dg-day-review", class "dg-day-heading" ] [ text "This week" ]
        , button [ class "dg-flat-button dg-day-link", onClick (Send (Command.OpenView "review")) ]
            [ span [ class "dg-day-title" ] [ text "Weekly Review" ]
            , aboutLine
                (if review.done >= review.total then
                    "Done for this week"

                 else
                    String.fromInt review.done ++ " of " ++ Ui.plural review.total "Project" ++ " reviewed"
                )
            , arrow
            ]
        ]


guideGroup : ( String, List View ) -> Html Msg
guideGroup ( heading, views ) =
    div [ class "dg-day-guide-group" ]
        [ p [ class "dg-day-question" ] [ text heading ]
        , ul [ class "dg-day-rows" ] (List.map guideRow views)
        ]


guideRow : View -> Html Msg
guideRow entry =
    li []
        [ button [ class "dg-flat-button dg-day-link", onClick (Send (Command.OpenView entry.view)) ]
            [ span [ class "dg-day-title" ]
                (text entry.name
                    :: (if entry.dot then
                            [ span [ class "dg-attention-dot", attribute "aria-hidden" "true" ] [], Ui.srOnly " (something is waiting)" ]

                        else
                            []
                       )
                )
            , aboutLine entry.about
            , arrow
            ]
        ]


arrow : Html Msg
arrow =
    span [ class "dg-day-arrow", attribute "aria-hidden" "true" ] [ text "›" ]


captureBar : Model -> Html Msg
captureBar model =
    footer [ class "dg-day-capture" ]
        [ Ui.labelled "Capture to the Inbox"
            (input
                [ type_ "text"
                , placeholder "What’s on your mind?"
                , value model.draft
                , onInput SetDraft
                , Ui.onEnter { enter = Capture, ignore = NoOp }
                ]
                []
            )
        , button [ onClick Capture, disabled (String.isEmpty (String.trim model.draft)) ] (Ui.iconLabel "+" "Capture")
        ]



-- DECIDE


decideScreen : Model -> Html Msg
decideScreen model =
    let
        state =
            model.state

        left =
            List.length state.decisions
    in
    div [ class "dg-decide" ]
        [ header [ class "dg-decide-bar" ]
            [ button [ class "dg-flat-button dg-icon-button", onClick (Show Today) ] (Ui.iconLabel "←" "Back to Today")
            , progress (List.length state.log) left
            , span [ class "dg-decide-left" ] [ text (String.fromInt left ++ " left") ]
            ]
        , case state.decisions of
            decision :: _ ->
                Keyed.node "div" [ class "dg-decide-body" ] [ ( decision.key, question model decision ) ]

            [] ->
                theEnd state
        , undoBar state
        ]


progress : Int -> Int -> Html Msg
progress made left =
    let
        total =
            made + left
    in
    div [ class "dg-decide-progress", attribute "aria-hidden" "true" ]
        [ span
            [ class "dg-decide-done"
            , Ui.cssVariable "--dg-done"
                (String.fromFloat
                    (if total == 0 then
                        1

                     else
                        toFloat made / toFloat total
                    )
                )
            ]
            []
        ]


question : Model -> Decision -> Html Msg
question model decision =
    div [ class "dg-decide-question" ]
        [ div [ class "dg-decide-card" ]
            [ p [ class "dg-decide-source" ] [ text decision.source ]
            , h2 [ id "dg-decide-title", attribute "tabindex" "-1" ] [ text decision.title ]
            , if model.state.note == "" then
                text ""

              else
                p [ class "dg-decide-note" ] [ text model.state.note ]
            ]
        , errorView model
        , case model.wording of
            Just wording ->
                wordsView model decision wording

            Nothing ->
                choices decision
        ]


ask : String -> String
ask kind =
    case kind of
        "inbox" ->
            "What is it?"

        "follow-up" ->
            "Where does it stand?"

        "stuck" ->
            "What moves it?"

        _ ->
            "What’s true now?"


choices : Decision -> Html Msg
choices decision =
    let
        choice option =
            button [ class "dg-decide-choice", onClick (Choose decision option) ]
                [ span [ class "dg-decide-label" ] [ text option.label ], span [ class "dg-decide-hint" ] [ text option.hint ] ]
    in
    div [ class "dg-decide-answers" ]
        [ p [ class "dg-decide-ask", id "dg-decide-ask" ] [ text (ask decision.kind) ]
        , div [ class "dg-decide-choices", attribute "role" "group", attribute "aria-labelledby" "dg-decide-ask" ] (List.map choice decision.options)
        , button [ class "dg-flat-button dg-decide-later", onClick (Later decision) ] [ text "Not now, ask tomorrow" ]
        ]


wordsView : Model -> Decision -> Wording -> Html Msg
wordsView model decision wording =
    let
        typed =
            Maybe.withDefault "" wording.elsewhere

        typing =
            wording.elsewhere /= Nothing || List.isEmpty model.state.contexts
    in
    div [ class "dg-decide-answers" ]
        [ Html.label [ class "dg-decide-ask", Html.Attributes.for "dg-decide-words" ] [ text "What’s the next step?" ]
        , input [ id "dg-decide-words", type_ "text", value wording.words, onInput SetWords ] []
        , p [ class "dg-decide-ask", id "dg-decide-where" ] [ text "Where can you do it?" ]
        , div [ class "dg-decide-places", attribute "role" "group", attribute "aria-labelledby" "dg-decide-where" ]
            (List.map (\( name, _ ) -> button [ onClick (Place decision name) ] [ text name ]) (List.take 8 model.state.contexts)
                ++ (if typing then
                        []

                    else
                        [ button [ onClick OpenElsewhere ] [ text "Another…" ] ]
                   )
            )
        , if typing then
            div [ class "dg-decide-elsewhere" ]
                [ Ui.labelled "Another context"
                    (input
                        [ id "dg-decide-elsewhere"
                        , type_ "text"
                        , placeholder "Another context"
                        , value typed
                        , onInput SetElsewhere
                        , Ui.onEnter { enter = Place decision typed, ignore = NoOp }
                        ]
                        []
                    )
                , button [ onClick (Place decision typed) ] [ text "Save" ]
                ]

          else
            text ""
        , button [ class "dg-flat-button dg-decide-later", onClick BackToChoices ] [ text "Back to the choices" ]
        ]


theEnd : State -> Html Msg
theEnd state =
    div [ class "dg-decide-body dg-decide-end" ]
        [ h2 [ id "dg-decide-title", attribute "tabindex" "-1" ]
            [ text
                (if List.isEmpty state.log then
                    "Nothing to decide"

                 else
                    "That was all of it"
                )
            ]
        , ol [ class "dg-decide-log" ]
            (List.map
                (\( title, result ) -> li [] [ span [ class "dg-day-title" ] [ text title ], span [ class "dg-day-about" ] [ text result ] ])
                state.log
            )
        , button [ class "mod-cta dg-day-decide", onClick (Show Today) ] [ text "Back to Today" ]
        ]


{-| What was decided last, with the way back: in the page rather than in a notice, which would
cover the next question and take back a whole run at once.
-}
undoBar : State -> Html Msg
undoBar state =
    case ( state.canUndo, List.head (List.reverse state.log) ) of
        ( True, Just ( title, result ) ) ->
            div [ class "dg-decide-undo", attribute "role" "status" ]
                [ span [ class "dg-decide-last" ] [ strong [] [ text title ], text (" " ++ result) ]
                , button [ onClick (Send Command.Undo) ] [ text "Undo" ]
                ]

        _ ->
            text ""



-- DECODING


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "today" ->
                        Decode.map StateEvent (Decode.field "today" stateDecoder)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )


stateDecoder : Decoder State
stateDecoder =
    let
        with name decoder =
            Decode.map2 (|>) (Decode.field name decoder)

        pair left right decoder =
            Decode.list (Decode.map2 Tuple.pair (Decode.field left Decode.string) (Decode.field right decoder))
    in
    Decode.succeed State
        |> with "decisions" (Decode.list decisionDecoder)
        |> with "minutes" Decode.int
        |> with "putOff" Decode.int
        |> with "note" Decode.string
        |> with "log" (pair "title" "result" Decode.string)
        |> with "canUndo" Decode.bool
        |> with "forToday" (Decode.list (Decode.map3 Entry (Decode.field "id" Decode.string) (Decode.field "title" Decode.string) (Decode.field "detail" Decode.string)))
        |> with "fixed" (Decode.list (Decode.map3 Fixed (Decode.field "time" Decode.string) (Decode.field "title" Decode.string) (Decode.field "when" Decode.string)))
        |> Decode.map2 (|>) suggestedDecoder
        |> with "calendarProblem" Decode.string
        |> with "contexts" (pair "name" "count" Decode.int)
        |> with "review" (Decode.map2 (\done total -> { done = done, total = total }) (Decode.field "done" Decode.int) (Decode.field "total" Decode.int))
        |> with "guide" (pair "question" "views" (Decode.list viewDecoder))


suggestedDecoder : Decoder Suggested
suggestedDecoder =
    let
        suggestion =
            Decode.map3 (\title detail started -> Suggested { title = title, detail = detail, started = started })
                (Decode.field "title" Decode.string)
                (Decode.field "detail" Decode.string)
                (Decode.field "started" Decode.bool)
    in
    Decode.maybe (Decode.field "suggestion" Decode.value)
        |> Decode.andThen
            (\sent ->
                case sent of
                    Nothing ->
                        Decode.succeed Gathering

                    Just _ ->
                        Decode.field "suggestion" (Decode.oneOf [ Decode.null NothingFits, suggestion ])
            )


decisionDecoder : Decoder Decision
decisionDecoder =
    Decode.map6 Decision
        (Decode.field "key" Decode.string)
        (Decode.field "kind" Decode.string)
        (Decode.field "source" Decode.string)
        (Decode.field "title" Decode.string)
        (Decode.field "words" Decode.string)
        (Decode.field "options"
            (Decode.list
                (Decode.map4 Option
                    (Decode.field "choice" Decode.string)
                    (Decode.field "label" Decode.string)
                    (Decode.field "hint" Decode.string)
                    (Decode.field "needsWords" Decode.bool)
                )
            )
        )


viewDecoder : Decoder View
viewDecoder =
    Decode.map4 View
        (Decode.field "view" Decode.string)
        (Decode.field "name" Decode.string)
        (Decode.field "about" Decode.string)
        (Decode.field "dot" Decode.bool)
