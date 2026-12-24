port module NextMove exposing (main)

{-| "What to do next?": one suggestion, large, with the rules' next few as plain rows under it,
shown at once and never moved, and the ChatGPT plan's picks below them once it answers. What was
done today comes first, in one line. It opens on a quick look ("I have [an hour] and [normal]
energy", the rest is the last check-in's), so something worth
doing shows before anything is asked; "Tell me more" opens the full check-in (energy, tiredness,
mood, stress, time available, hungry / thirsty / restless).
The time ends at the next commitment on the calendar, and one of the Actions' modes can be named, so
Actions that have it come first, and the contexts possible now, so the others stay away. An Action is started and finished on its large card, without leaving.
The host gathers them from fixed buckets and keeps the check-ins; this view only asks and shows.
-}

import Browser
import Browser.Dom as Dom
import Dict exposing (Dict)
import Gtd.Command exposing (CheckInAnswers)
import Gtd.Command.NextMove as Command exposing (Command)
import Gtd.Mode as Mode
import Gtd.Ui as Ui
import Html exposing (Html, button, div, h2, h3, header, li, p, section, span, strong, text, textarea, ul)
import Html.Attributes exposing (attribute, class, classList, id, placeholder, rows, style, value)
import Html.Events exposing (onClick, onInput)
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Kit.Host as Host exposing (Requests)
import Kit.Links as Links
import Kit.Ui as Ui
import Task


port nextMoveToHost : Encode.Value -> Cmd msg


port nextMoveFromHost : (Decode.Value -> msg) -> Sub msg



-- STATE FROM THE HOST


type alias Suggestion =
    { id : String
    , bucket : String
    , label : String
    , title : String
    , minutes : Int

    -- How long to give it now, within the time there is.
    , slice : Int
    , energy : String
    , facts : List String
    , project : String
    , context : String
    , mode : String
    , focus : Bool

    -- The Project in focus it belongs to, or empty, and whether it is the step that Project brings.
    , focusProject : String
    , along : Bool

    -- Where an Action opens ("project", "board", "brainstorm"); empty for anything else, which can't be finished here.
    , place : String

    -- An Action's note, which the note links in its title start from.
    , path : String

    -- An Action's Project cover, faint behind it when it is the one suggested; empty otherwise.
    , cover : String
    }


type alias Wildcard =
    { title : String, reason : String }


type alias Pick =
    { id : String, reason : String }


type alias Slice =
    { minutes : Int, line : String }


{-| One check-in's suggestions. `suggestions` are in the rules' order and keep their places while
the session is shown (the host drops what was finished elsewhere and adds what is new); the model's
picks point into them and are shown in a column of their own.
-}
type alias Session =
    { checkInId : String
    , quick : Bool
    , calm : Bool
    , level : String
    , answers : CheckInAnswers
    , health : List String

    -- The sleep score low energy is guessed from, until the person says how they are.
    , poorNight : Maybe Int
    , ranking : String
    , rankingNote : String
    , picks : List Pick
    , modelSlice : Maybe Slice
    , wildcard : Maybe Wildcard
    , suggestions : List Suggestion
    , chosen : String
    , dismissed : List String
    }


{-| One line of "Already today": what kind, what it says, and the titles behind it.
-}
type alias TodayLine =
    { kind : String, text : String, detail : String }


type alias State =
    { today : List TodayLine
    , recent : Maybe { answers : CheckInAnswers, minutesAgo : Int }
    , planReady : Bool
    , session : Maybe Session
    , calendar : Calendar

    -- The modes the open Actions have, the most used first.
    , modes : List String

    -- Their contexts, the most used first, without the reading list's.
    , contexts : List String

    -- What many Actions or Projects lack, on the days there is something worth filling in.
    , fillIn : Maybe FillIn
    }


{-| What is on the calendar: under way until a time, next at a time, and why Google Calendar
couldn't be read, if it couldn't.
-}
type alias Calendar =
    { now : Maybe ( String, String ), next : Maybe ( String, String ), problem : String }


type alias FillIn =
    { detail : String, count : Int }


{-| How many suggestions are shown first; `TOP_COUNT` in `src/domain/next-move.ts`.
-}
topCount : Int
topCount =
    5



-- MODEL


type alias Model =
    { state : State
    , form : CheckInAnswers
    , showAll : Bool
    , showToday : Bool
    , showModelMore : Bool

    -- Which word of the quick look's sentence has its choices open.
    , picking : Maybe Word
    , requests : Requests ()
    , error : Maybe String
    }


{-| The choices in "I have [an hour] and [normal] energy, in [any] mode and [any] context."
-}
type Word
    = TimeWord
    | EnergyWord
    | ModeWord
    | ContextWord


type Scale
    = Energy
    | Tiredness
    | Mood
    | Stress


type Toggle
    = Hungry
    | Thirsty
    | Restless


type Msg
    = GotHost Decode.Value
    | SetScale Scale Int
    | SetAvailable String
    | Flip Toggle
    | FlipAway String
    | SetMode String
    | SetContexts (List String)
    | SetNote String
    | Submit
    | SameAsBefore
    | ToggleAll
    | ToggleToday
    | ToggleModelMore
    | OpenWord Word
    | Look { energy : String, available : String, mode : String, contexts : List String }
    | Send Command
    | Focused


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , subscriptions = \_ -> nextMoveFromHost GotHost
        , view = view
        }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    case Decode.decodeValue stateDecoder flags of
        Ok state ->
            ( { state = state, form = startingForm state, showAll = False, showToday = False, showModelMore = False, picking = Nothing, requests = Host.noRequests, error = Nothing }, Cmd.none )

        Err error ->
            ( { state = emptyState, form = defaultAnswers, showAll = False, showToday = False, showModelMore = False, picking = Nothing, requests = Host.noRequests, error = Just (Decode.errorToString error) }, Cmd.none )


emptyState : State
emptyState =
    { today = [], recent = Nothing, planReady = False, session = Nothing, calendar = { now = Nothing, next = Nothing, problem = "" }, modes = [], contexts = [], fillIn = Nothing }


defaultAnswers : CheckInAnswers
defaultAnswers =
    { energy = 3, tiredness = 3, mood = 3, stress = 3, available = "1h", hungry = False, thirsty = False, restless = False, mode = "", contexts = [], note = "", away = [] }


{-| A recent check-in's answers to start from, without its note: the scales rarely change in
three quarters of an hour, but what was on the mind did.
-}
startingForm : State -> CheckInAnswers
startingForm state =
    case state.recent of
        Just recent ->
            let
                answers =
                    recent.answers
            in
            { answers | note = "", away = [] }

        Nothing ->
            defaultAnswers



-- UPDATE


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    let
        form =
            model.form
    in
    case msg of
        GotHost value ->
            receiveHost value model

        SetScale scale amount ->
            ( { model
                | form =
                    case scale of
                        Energy ->
                            { form | energy = amount }

                        Tiredness ->
                            { form | tiredness = amount }

                        Mood ->
                            { form | mood = amount }

                        Stress ->
                            { form | stress = amount }
              }
            , Cmd.none
            )

        SetAvailable available ->
            ( { model | form = { form | available = available } }, Cmd.none )

        Flip toggle ->
            ( { model
                | form =
                    case toggle of
                        Hungry ->
                            { form | hungry = not form.hungry }

                        Thirsty ->
                            { form | thirsty = not form.thirsty }

                        Restless ->
                            { form | restless = not form.restless }
              }
            , Cmd.none
            )

        FlipAway reason ->
            ( { model
                | form =
                    { form
                        | away =
                            if List.member reason form.away then
                                List.filter ((/=) reason) form.away

                            else
                                form.away ++ [ reason ]
                    }
              }
            , Cmd.none
            )

        SetMode mode ->
            ( { model | form = { form | mode = mode } }, Cmd.none )

        SetContexts contexts ->
            ( { model | form = { form | contexts = contexts } }, Cmd.none )

        SetNote note ->
            ( { model | form = { form | note = note } }, Cmd.none )

        Submit ->
            send (Command.CheckIn model.form) { model | showAll = False, showModelMore = False }

        SameAsBefore ->
            case model.state.recent of
                Just recent ->
                    send (Command.CheckIn recent.answers) { model | showAll = False, showModelMore = False }

                Nothing ->
                    ( model, Cmd.none )

        ToggleAll ->
            ( { model | showAll = not model.showAll }, Cmd.none )

        ToggleToday ->
            ( { model | showToday = not model.showToday }, Cmd.none )

        ToggleModelMore ->
            ( { model | showModelMore = not model.showModelMore }, Cmd.none )

        OpenWord word ->
            ( { model
                | picking =
                    if model.picking == Just word then
                        Nothing

                    else
                        Just word
              }
            , Cmd.none
            )

        Look choice ->
            send (Command.QuickLook choice)
                { model
                    | picking =
                        -- Several contexts can be possible at once, so their choices stay open.
                        if model.picking == Just ContextWord then
                            model.picking

                        else
                            Nothing
                    , showAll = False
                    , showModelMore = False
                }

        Send command ->
            send command model

        Focused ->
            ( model, Cmd.none )


send : Command -> Model -> ( Model, Cmd Msg )
send command model =
    let
        ( requestId, requests ) =
            Host.issue () model.requests
    in
    ( { model | requests = requests, error = Nothing }, nextMoveToHost (Host.envelope requestId (Command.encode command)) )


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
                    -- Back at the survey after a check-in or quick look: start from the answers just shown.
                    form =
                        case ( model.state.session, state.session ) of
                            ( Just previous, Nothing ) ->
                                let
                                    answers =
                                        previous.answers
                                in
                                { answers | note = "", away = [] }

                            _ ->
                                model.form
                in
                ( { model | state = state, form = form }, focusStarted model.state state )

            Ok (Replied outcome) ->
                let
                    ( _, requests ) =
                        Host.resolve outcome.requestId model.requests
                in
                case outcome.result of
                    Err message ->
                        ( { model | requests = requests, error = Just message }, Cmd.none )

                    Ok _ ->
                        ( { model | requests = requests }, Cmd.none )

            Err error ->
                ( { model | error = Just (Decode.errorToString error) }, Cmd.none )


{-| An Action just started from further down becomes the large card at the top: its "Done" takes the
focus, which brings it into sight.
-}
focusStarted : State -> State -> Cmd Msg
focusStarted before after =
    let
        started state =
            Maybe.andThen startedAction state.session |> Maybe.map .id
    in
    case ( Maybe.map .checkInId before.session, started after ) of
        ( Just _, Just id ) ->
            if started before == Just id then
                Cmd.none

            else
                Task.attempt (\_ -> Focused) (Dom.focus doneId)

        _ ->
            Cmd.none


{-| The Action being done: chosen, still to do, and not set aside since.
-}
startedAction : Session -> Maybe Suggestion
startedAction session =
    session.suggestions
        |> List.filter (\suggestion -> suggestion.id == session.chosen && suggestion.place /= "" && not (List.member suggestion.id session.dismissed))
        |> List.head


doneId : String
doneId =
    "dg-next-move-done"



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "dg-view dg-next-move-view" ]
        [ header [ class "dg-view-header" ]
            [ div [ class "dg-view-title" ] [ h2 [] [ text "What to do next?" ] ]
            , case model.state.session of
                Just session ->
                    div [ class "dg-header-actions" ]
                        [ calmSwitch session
                        , button [ class "dg-next-move-new", onClick (Send Command.NewCheckIn) ]
                            [ text
                                (if session.quick then
                                    "Tell me more"

                                 else
                                    "New check-in"
                                )
                            ]
                        ]

                Nothing ->
                    text ""
            ]
        , Ui.maybeView model.error (\message -> div [ class "dg-panel dg-error" ] [ text ("⚠ " ++ message) ])
        , div [ class "dg-next-move-body" ]
            [ case model.state.session of
                Just session ->
                    suggestionsView model session

                Nothing ->
                    surveyView model
            ]
        ]



-- SURVEY


surveyView : Model -> Html Msg
surveyView model =
    let
        form =
            model.form
    in
    section [ class "dg-next-move-survey", Ui.onModEnter Submit ]
        [ Ui.maybeView model.state.recent
            (\recent ->
                div [ class "dg-next-move-recent" ]
                    [ span [] [ text ("Your last check-in was " ++ minutesAgoText recent.minutesAgo ++ ".") ]
                    , button [ onClick SameAsBefore ] [ text "Same as before" ]
                    ]
            )
        , p [ class "dg-next-move-intro" ] [ text "How are you right now?" ]
        , scaleRow "energy" "Energy" ( "drained", "full of energy" ) Energy form.energy
        , scaleRow "tiredness" "Tiredness" ( "wide awake", "very tired" ) Tiredness form.tiredness
        , scaleRow "mood" "Mood" ( "low", "good" ) Mood form.mood
        , scaleRow "stress" "Stress" ( "calm", "very tense" ) Stress form.stress
        , choiceRow "available"
            "Time until the next commitment"
            (List.map
                (\( key, label ) ->
                    pressButton (shownTime model.state form.available == key) (SetAvailable key) [ text label ]
                )
                (availableChoices model.state)
            )
        , calendarLine model.state
        , choiceRow "body"
            "Right now I'm…"
            [ pressButton form.hungry (Flip Hungry) [ text "Hungry" ]
            , pressButton form.thirsty (Flip Thirsty) [ text "Thirsty" ]
            , pressButton form.restless (Flip Restless) [ text "Restless" ]
            ]
        , if List.isEmpty (modeChoices model.state form.mode) then
            text ""

          else
            choiceRow "mode"
                "Mode"
                (List.map
                    (\( key, label ) -> pressButton (form.mode == key) (SetMode key) [ text label ])
                    (modeChoices model.state form.mode)
                )
        , if List.isEmpty (contextChoices model.state form.contexts) then
            text ""

          else
            choiceRow "context" "Contexts possible now" (contextButtons model.state form.contexts SetContexts)
        , choiceRow "away"
            "If you stayed away, why? (optional)"
            (List.map
                (\( key, label ) -> pressButton (List.member key form.away) (FlipAway key) [ text label ])
                awayReasons
            )
        , Ui.labelled "Anything else on your mind"
            (textarea
                [ class "dg-next-move-note"
                , rows 2
                , value form.note
                , placeholder "Anything else on your mind? (optional)"
                , onInput SetNote
                ]
                []
            )
        , div [ class "dg-next-move-controls" ]
            [ button [ class "mod-cta", onClick Submit ] [ text "Suggest" ]
            , button [ onClick (Send Command.BackToSuggestions) ] [ text "Back" ]
            , span [ class "dg-next-move-hint" ]
                [ text
                    (if model.state.planReady then
                        "ChatGPT's picks appear beside the rules' order."

                     else
                        "Ordered by rules; signing in with ChatGPT (Chat settings) adds its picks beside them."
                    )
                ]
            ]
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


scaleRow : String -> String -> ( String, String ) -> Scale -> Int -> Html Msg
scaleRow key name ( low, high ) scale current =
    choiceRow key
        name
        [ span [ class "dg-next-move-end is-low" ] [ text low ]
        , div [ class "dg-next-move-scale" ]
            (List.map
                (\amount ->
                    pressButton (amount == current) (SetScale scale amount) [ text (String.fromInt amount) ]
                )
                (List.range 1 5)
            )
        , span [ class "dg-next-move-end" ] [ text high ]
        ]


{-| A labelled group of choices; the label names the group for screen readers too.
-}
choiceRow : String -> String -> List (Html Msg) -> Html Msg
choiceRow key name choices =
    let
        labelId =
            "dg-next-move-" ++ key
    in
    div [ class "dg-next-move-row" ]
        [ span [ class "dg-next-move-label", id labelId ] [ text name ]
        , div [ class "dg-next-move-choices", attribute "role" "group", attribute "aria-labelledby" labelId ] choices
        ]


pressButton : Bool -> Msg -> List (Html Msg) -> Html Msg
pressButton pressed msg content =
    button
        [ classList [ ( "dg-next-move-choice", True ), ( "is-pressed", pressed ) ]
        , attribute "aria-pressed" (Ui.boolAttribute pressed)
        , onClick msg
        ]
        content



-- SUGGESTIONS


suggestionsView : Model -> Session -> Html Msg
suggestionsView model session =
    let
        notDismissed =
            List.filter (\suggestion -> not (List.member suggestion.id session.dismissed)) session.suggestions

        -- The Action being done is the large card, wherever it was picked; the rest keeps its order.
        open =
            case startedAction session of
                Just started ->
                    started :: List.filter (\suggestion -> suggestion.id /= started.id) notDismissed

                Nothing ->
                    notDismissed

        -- "Too much" sends only its few; they are all there is to show.
        top =
            if session.calm then
                open

            else
                List.take topCount open

        -- Everything past the rules' first five, so the list doesn't change when ChatGPT answers.
        rest =
            if session.calm then
                []

            else
                List.drop topCount open
    in
    div [ class "dg-next-move-suggestions" ]
        [ todayStrip model
        , if session.quick then
            quickSentence model session

          else
            checkInSummary model.state session
        , calendarLine model.state
        , case top of
            [] ->
                Ui.emptyState Ui.Calm "Nothing left to suggest" "Everything was set aside. Check in again, or rest for a moment."

            first :: others ->
                heroCard session first others
        , if session.calm then
            text ""

          else
            Ui.maybeView model.state.fillIn fillInCard
        , if List.isEmpty top || session.calm || not (showsModelColumn model session) then
            text ""

          else
            modelSection model session open
        , if List.isEmpty rest then
            text ""

          else
            section [ class "dg-next-move-all" ]
                [ button
                    [ class "dg-flat-button dg-next-move-all-toggle"
                    , attribute "aria-expanded" (Ui.boolAttribute model.showAll)
                    , onClick ToggleAll
                    ]
                    [ text
                        ((if model.showAll then
                            "▾ "

                          else
                            "▸ "
                         )
                            ++ "All options ("
                            ++ String.fromInt (List.length rest)
                            ++ " more)"
                        )
                    ]
                , if model.showAll then
                    div [] (List.map (groupView session) (groups rest))

                  else
                    text ""
                ]
        ]


{-| "Too much": the list itself can be the trouble, so one press leaves three small things. The
host picks them (`calmRank`); pressed again, the rules' order is back as it was.
-}
calmSwitch : Session -> Html Msg
calmSwitch session =
    button
        [ classList [ ( "dg-flat-button dg-next-move-calm-toggle", True ), ( "is-pressed", session.calm ) ]
        , attribute "aria-pressed" (Ui.boolAttribute session.calm)
        , onClick (Send (Command.Calm (not session.calm)))
        ]
        [ text
            (if session.calm then
                "Show all"

             else
                "Too much?"
            )
        ]


{-| What was done today, first thing on the page and one line long: the reward before the next
task. Its titles open below on request. On a day with nothing yet there is nothing here, not a
line saying so.
-}
todayStrip : Model -> Html Msg
todayStrip model =
    let
        lines =
            model.state.today

        chips =
            Ui.srOnly "Already today: "
                :: List.map (\line -> span [ class ("dg-next-move-today-chip is-" ++ line.kind) ] [ text line.text ]) lines

        details =
            List.filter (\line -> not (String.isEmpty line.detail)) lines
    in
    if List.isEmpty lines then
        text ""

    else if List.isEmpty details then
        section [ class "dg-next-move-today" ] [ div [ class "dg-next-move-today-strip" ] chips ]

    else
        section [ class "dg-next-move-today" ]
            [ button
                [ class "dg-flat-button dg-next-move-today-strip"
                , attribute "aria-expanded" (Ui.boolAttribute model.showToday)
                , onClick ToggleToday
                ]
                (chips
                    ++ [ span [ class "dg-next-move-today-more", attribute "aria-hidden" "true" ]
                            [ text
                                (if model.showToday then
                                    "▾"

                                 else
                                    "▸"
                                )
                            ]
                       ]
                )
            , if model.showToday then
                ul [ class "dg-next-move-today-lines" ]
                    (List.map
                        (\line ->
                            li [ class "dg-next-move-today-line" ]
                                [ span [ class "dg-next-move-today-text" ] [ text line.text ]
                                , span [ class "dg-next-move-today-detail" ] [ text line.detail ]
                                ]
                        )
                        details
                    )

              else
                text ""
            ]


{-| The one suggestion, large, with one button to start and one to see the next; the others
follow as plain rows that are picked by a tap.
-}
heroCard : Session -> Suggestion -> List Suggestion -> Html Msg
heroCard session suggestion others =
    let
        chosen =
            session.chosen == suggestion.id

        isAction =
            suggestion.place /= ""

        ids =
            { checkInId = session.checkInId, id = suggestion.id }

        minor msg label =
            button [ class "dg-flat-button dg-next-move-else", onClick (Send msg) ] [ text label ]
    in
    div [ class "dg-next-move-pick" ]
        [ section
            [ classList
                [ ( "dg-next-move-hero", True )
                , ( "has-backdrop", suggestion.cover /= "" )
                , ( "is-chosen", chosen )
                , ( "dg-in-focus", suggestion.focus || suggestion.along )
                ]
            , attribute "aria-labelledby" "dg-next-move-hero-title"
            ]
            [ if suggestion.cover == "" then
                text ""

              else
                -- The Project's cover, blurred and faint, as behind the running Sitting.
                div [ class "dg-next-move-backdrop", attribute "aria-hidden" "true", style "background-image" ("url(\"" ++ suggestion.cover ++ "\")") ] []
            , div [ class "dg-next-move-hero-head" ]
                [ bucketIcon suggestion
                , div [ class "dg-next-move-hero-text" ]
                    [ strong [ class "dg-next-move-hero-title", id "dg-next-move-hero-title" ] (heroTitle suggestion)
                    , heroDetails suggestion
                    ]
                ]
            , div [ class "dg-next-move-hero-actions" ]
                (if isAction && chosen then
                    [ button [ class "dg-next-move-start mod-cta", id doneId, onClick (Send (Command.Finish ids)) ] [ text "✓ Done" ]
                    , div [ class "dg-next-move-minor" ]
                        [ minor (Command.OpenPlace suggestion.id) (placeLabel suggestion.place)
                        , minor (Command.Dismiss ids) "Something else"
                        ]
                    ]

                 else
                    [ button
                        [ classList [ ( "dg-next-move-start", True ), ( "mod-cta", not chosen ) ]
                        , onClick (Send (Command.Take ids))
                        ]
                        [ text (doLabel suggestion chosen) ]
                    , if chosen then
                        span [ class "dg-next-move-chosen" ] [ text "✓ Chosen" ]

                      else
                        div [ class "dg-next-move-minor" ]
                            [ if isAction then
                                minor (Command.Finish ids) "✓ Done already"

                              else
                                text ""
                            , minor (Command.Dismiss ids) "Something else"
                            ]
                    ]
                )
            ]
        , if List.isEmpty others then
            text ""

          else
            section [ class "dg-next-move-others", attribute "aria-labelledby" "dg-next-move-others-heading" ]
                [ h3 [ class "dg-next-move-section-heading", id "dg-next-move-others-heading" ] [ text "Or" ]
                , ul [ class "dg-next-move-options" ] (List.map (optionRow session "") others)
                ]
        ]


{-| An Action is done from here, so the links in its title open; they are often what it is about.
-}
heroTitle : Suggestion -> List (Html Msg)
heroTitle suggestion =
    if suggestion.place == "" then
        [ text suggestion.title ]

    else
        Links.view
            { openUrl = \url -> Send (Command.OpenLink url)
            , openNote = \link -> Send (Command.OpenNoteLink link suggestion.path)
            }
            suggestion.title


placeLabel : String -> String
placeLabel place =
    case place of
        "project" ->
            "Open Project"

        "brainstorm" ->
            "Brainstorm"

        _ ->
            "Show on the board"


{-| One line under the hero's title: the time slice, the top Project, the context, the mode, focus
and the first fact. The rest of the facts stay with the model.
-}
heroDetails : Suggestion -> Html Msg
heroDetails suggestion =
    let
        topProject =
            String.split " > " suggestion.project |> List.head |> Maybe.withDefault ""

        parts =
            List.concat
                [ [ [ span [ attribute "aria-hidden" "true" ] [ text "⏱ " ], text (String.fromInt suggestion.slice ++ " min") ] ]
                , if suggestion.focusProject /= "" then
                    [ [ Ui.star, text suggestion.focusProject ] ]

                  else if String.isEmpty topProject then
                    []

                  else
                    [ [ span [ attribute "aria-hidden" "true" ] [ text "📁 " ], Ui.srOnly "Project: ", text topProject ] ]
                , if String.isEmpty suggestion.context then
                    []

                  else
                    [ Ui.contextLabel suggestion.context ]
                , if String.isEmpty suggestion.mode then
                    []

                  else
                    [ [ Mode.badge suggestion.mode ] ]
                , List.map
                    (\fact ->
                        [ if fact == "overdue" then
                            Ui.dueDate True fact

                          else
                            text fact
                        ]
                    )
                    -- The stars say the focus already.
                    (suggestion.facts |> List.filter (not << String.contains "in focus" << String.toLower) |> List.take 1)
                ]
    in
    div [ class "dg-next-move-hero-details" ]
        (List.map (span []) parts ++ [ Ui.focusBadge suggestion.focus ])


{-| A suggestion as one tappable row: its icon, its title (and the model's reason, when it has
one), its minutes. Tapping takes it, as "Start" does: an Action becomes the large card.
-}
optionRow : Session -> String -> Suggestion -> Html Msg
optionRow session reason suggestion =
    let
        chosen =
            session.chosen == suggestion.id
    in
    li [ classList [ ( "dg-next-move-option", True ), ( "is-chosen", chosen ), ( "dg-in-focus", suggestion.focus || suggestion.along ) ] ]
        [ button
            [ class "dg-flat-button dg-next-move-option-button"
            , onClick (Send (Command.Take { checkInId = session.checkInId, id = suggestion.id }))
            ]
            [ bucketIcon suggestion
            , span [ class "dg-next-move-option-main" ]
                [ span [ class "dg-next-move-option-title" ] [ text (Ui.plainTitle suggestion.title), Ui.focusBadge suggestion.focus ]
                , if suggestion.along then
                    span [ class "dg-next-move-option-project" ] [ Ui.star, text suggestion.focusProject ]

                  else
                    text ""
                , if String.isEmpty reason then
                    text ""

                  else
                    span [ class "dg-next-move-reason" ] [ text reason ]
                ]
            , span [ class "dg-next-move-option-end" ]
                [ text
                    (if chosen then
                        "✓ Chosen"

                     else if suggestion.minutes > 0 then
                        String.fromInt suggestion.minutes ++ " min"

                     else
                        ""
                    )
                ]
            ]
        ]


{-| Details left out make the suggestions worse, so now and then one kind is offered here to fill
in: at most once a day, and gone for the day once opened or set aside. It is above ChatGPT's
picks, so that their arrival doesn't move it.
-}
fillInCard : FillIn -> Html Msg
fillInCard fillIn =
    section [ class "dg-fill-in-card", attribute "aria-labelledby" "dg-fill-in-title" ]
        [ div [ class "dg-fill-in-card-text" ]
            [ strong [ id "dg-fill-in-title" ] [ text "Fill in details" ]
            , span []
                [ text
                    (case fillIn.detail of
                        "outcome" ->
                            Ui.plural fillIn.count "Project" ++ " have no desired outcome."

                        "energy" ->
                            Ui.plural fillIn.count "Action" ++ " have no energy level."

                        detail ->
                            Ui.plural fillIn.count "Action" ++ " have no " ++ detail ++ "."
                    )
                ]
            ]
        , button [ onClick (Send Command.OpenFillIn) ] [ text "Fill in a few" ]
        , button [ class "dg-icon-button dg-flat-button dg-fill-in-dismiss", onClick (Send Command.DismissFillIn) ]
            (Ui.iconLabel "×" "Not today")
        ]


{-| ChatGPT's picks below the rules' suggestions, so nothing on screen moves when it answers: its
first pick with the reason, the others on request, then "Ask again".
-}
modelSection : Model -> Session -> List Suggestion -> Html Msg
modelSection model session open =
    let
        againButton =
            if model.state.planReady then
                button [ class "dg-flat-button dg-next-move-again", onClick (Send Command.RankAgain) ]
                    [ text
                        (if session.ranking == "none" && String.isEmpty session.rankingNote then
                            "Ask ChatGPT"

                         else
                            "Ask again"
                        )
                    ]

            else
                text ""

        byId : Dict String Suggestion
        byId =
            Dict.fromList (List.map (\suggestion -> ( suggestion.id, suggestion )) open)

        picked =
            List.filterMap (\pick -> Dict.get pick.id byId |> Maybe.map (\suggestion -> ( pick.reason, suggestion ))) session.picks

        wildcard =
            case session.wildcard of
                Just idea ->
                    if List.member "wildcard" session.dismissed then
                        []

                    else
                        [ ( idea.reason
                          , { id = "wildcard"
                            , bucket = "wildcard"
                            , label = "Something else"
                            , title = idea.title
                            , minutes = 0
                            , slice = 0
                            , energy = "normal"
                            , facts = []
                            , project = ""
                            , context = ""
                            , mode = ""
                            , focus = False
                            , focusProject = ""
                            , along = False
                            , place = ""
                            , path = ""
                            , cover = ""
                            }
                          )
                        ]

                Nothing ->
                    []

        row ( reason, suggestion ) =
            optionRow session reason suggestion
    in
    section [ class "dg-next-move-model", attribute "aria-labelledby" "dg-next-move-model-heading" ]
        (h3 [ class "dg-next-move-section-heading", id "dg-next-move-model-heading" ] [ text "ChatGPT suggests" ]
            :: (case session.ranking of
                    "asking" ->
                        [ p [ class "dg-next-move-model-note" ] [ text "Asking ChatGPT…" ] ]

                    "model" ->
                        case picked ++ wildcard of
                            [] ->
                                [ p [ class "dg-next-move-model-note" ] [ text "Everything it picked was set aside." ], againButton ]

                            first :: more ->
                                [ ul [ class "dg-next-move-options" ]
                                    (row first
                                        :: (if model.showModelMore then
                                                List.map row more

                                            else
                                                []
                                           )
                                    )
                                , div [ class "dg-next-move-model-foot" ]
                                    [ if List.isEmpty more then
                                        text ""

                                      else
                                        button
                                            [ class "dg-flat-button dg-next-move-again"
                                            , attribute "aria-expanded" (Ui.boolAttribute model.showModelMore)
                                            , onClick ToggleModelMore
                                            ]
                                            [ text
                                                (if model.showModelMore then
                                                    "Fewer"

                                                 else
                                                    String.fromInt (List.length more) ++ " more from ChatGPT"
                                                )
                                            ]
                                    , againButton
                                    ]
                                ]

                    _ ->
                        [ if String.isEmpty session.rankingNote then
                            text ""

                          else
                            p [ class "dg-next-move-model-note" ] [ text session.rankingNote ]
                        , againButton
                        ]
               )
        )


{-| What kind of suggestion it is, as a picture; the kind's name is there for screen readers.
-}
bucketIcon : Suggestion -> Html Msg
bucketIcon suggestion =
    span [ class ("dg-next-move-icon is-" ++ suggestion.bucket) ]
        [ span [ attribute "aria-hidden" "true" ] [ text (bucketGlyph suggestion) ]
        , Ui.srOnly (suggestion.label ++ ": ")
        ]


bucketGlyph : Suggestion -> String
bucketGlyph suggestion =
    case suggestion.id of
        "body:walk" ->
            "🚶"

        "body:food" ->
            "🍲"

        "body:drink" ->
            "💧"

        "body:break" ->
            "☕"

        "body:nap" ->
            "😴"

        "body:wind-down" ->
            "🌙"

        "process:feeds" ->
            "📰"

        _ ->
            case suggestion.bucket of
                "actions" ->
                    "🎯"

                "process" ->
                    "📥"

                "sitting" ->
                    "⏳"

                "checklists" ->
                    "📋"

                "body" ->
                    "🌿"

                "reading" ->
                    "📖"

                "list" ->
                    "📝"

                "wildcard" ->
                    "✨"

                _ ->
                    "•"


checkInSummary : State -> Session -> Html Msg
checkInSummary state session =
    let
        answers =
            session.answers

        -- An emoji and the value; the name is there for screen readers.
        chip ( glyph, name, value ) =
            span [ class "dg-next-move-chip" ]
                [ span [ attribute "aria-hidden" "true" ] [ text glyph ], Ui.srOnly (name ++ " "), text value ]

        body =
            List.filterMap identity
                [ when answers.hungry ( "🍽️", "Hungry", "" )
                , when answers.thirsty ( "💧", "Thirsty", "" )
                , when answers.restless ( "🦶", "Restless", "" )
                , when (answers.mode /= "") ( Mode.symbol, "Mode", answers.mode )
                , when (not (List.isEmpty answers.contexts)) ( "📍", "Contexts", String.join ", " answers.contexts )
                ]
    in
    div [ class "dg-next-move-summary" ]
        (List.map chip
            ([ ( "⚡", "Energy", String.fromInt answers.energy )
             , ( "😴", "Tiredness", String.fromInt answers.tiredness )
             , ( moodGlyph answers.mood, "Mood", String.fromInt answers.mood )
             , ( "😬", "Stress", String.fromInt answers.stress )
             , ( "⏱", "Time", shortAvailable state answers.available )
             ]
                ++ body
            )
            ++ List.map (\line -> span [ class "dg-next-move-chip is-health" ] [ text line ]) session.health
        )


moodGlyph : Int -> String
moodGlyph mood =
    case mood of
        1 ->
            "😞"

        2 ->
            "🙁"

        4 ->
            "🙂"

        5 ->
            "😄"

        _ ->
            "😐"


shortAvailable : State -> String -> String
shortAvailable state available =
    case available of
        "next" ->
            untilNext state |> Maybe.withDefault "1h"

        "15m" ->
            "15m"

        "2h" ->
            "2h"

        "open" ->
            "open"

        _ ->
            "1h"


{-| The quick look's only questions as one sentence, "I have [until 14:00] and [normal] energy, in
[any] mode and [any] context.": each
word opens its choices below, and a choice gathers the suggestions again.
-}
quickSentence : Model -> Session -> Html Msg
quickSentence model session =
    let
        available =
            session.answers.available

        mode =
            session.answers.mode

        contexts =
            session.answers.contexts

        choice =
            { energy = session.level, available = available, mode = mode, contexts = contexts }

        modes =
            modeChoices model.state mode

        word which phrase =
            button
                [ classList [ ( "dg-flat-button dg-next-move-word", True ), ( "is-open", model.picking == Just which ) ]
                , attribute "aria-expanded" (Ui.boolAttribute (model.picking == Just which))
                , onClick (OpenWord which)
                ]
                [ text phrase, span [ class "dg-next-move-word-caret", attribute "aria-hidden" "true" ] [ text "▾" ] ]

        modeWords =
            if List.isEmpty modes then
                []

            else
                [ word ModeWord
                    (if mode == "" then
                        "any"

                     else
                        mode
                    )
                , text " mode"
                ]

        contextWords =
            if List.isEmpty (contextChoices model.state contexts) then
                []

            else
                [ word ContextWord
                    (if List.isEmpty contexts then
                        "any"

                     else
                        String.join " or " contexts
                    )
                , text " context"
                ]

        choices labelText options =
            div [ class "dg-next-move-choices dg-next-move-word-choices", attribute "role" "group", attribute "aria-labelledby" "dg-next-move-word-label" ]
                (span [ class "dg-sr-only", id "dg-next-move-word-label" ] [ text labelText ] :: options)
    in
    div [ class "dg-next-move-sentence" ]
        [ p [ class "dg-next-move-sentence-line" ]
            [ text "I have "
            , word TimeWord (timePhrase model.state available)
            , text " and "
            , word EnergyWord session.level
            , text " energy"
            , case List.intersperse [ text " and " ] (List.filter (not << List.isEmpty) [ modeWords, contextWords ]) of
                [] ->
                    text "."

                named ->
                    span [] (text ", in " :: List.concat named ++ [ text "." ])
            ]
        , Ui.maybeView session.poorNight
            (\score -> p [ class "dg-next-move-guess" ] [ text ("Low because your sleep score is " ++ String.fromInt score ++ ". Feeling better? Change it above.") ])
        , case model.picking of
            Just TimeWord ->
                choices "Time until the next commitment"
                    (List.map (\( key, label ) -> pressButton (available == key) (Look { choice | available = key }) [ text label ]) (availableChoices model.state))

            Just EnergyWord ->
                choices "Energy"
                    (List.map
                        (\( key, label ) -> pressButton (session.level == key) (Look { choice | energy = key }) [ text label ])
                        [ ( "low", "Low" ), ( "normal", "Normal" ), ( "high", "High" ) ]
                    )

            Just ModeWord ->
                choices "Mode" (List.map (\( key, label ) -> pressButton (mode == key) (Look { choice | mode = key }) [ text label ]) modes)

            Just ContextWord ->
                choices "Contexts possible now" (contextButtons model.state contexts (\chosen -> Look { choice | contexts = chosen }))

            Nothing ->
                text ""
        ]


{-| What is on the calendar now and next, and what kept it from being read.
-}
calendarLine : State -> Html Msg
calendarLine state =
    let
        entry label title =
            span [ class "dg-next-move-calendar-entry" ]
                [ span [ attribute "aria-hidden" "true" ] [ text "🗓 " ], Ui.srOnly "Calendar: ", text (label ++ " · " ++ title) ]

        parts =
            List.filterMap identity
                [ Maybe.map (\( title, end ) -> entry ("Now, until " ++ end) title) state.calendar.now
                , Maybe.map (\( title, start ) -> entry start title) state.calendar.next
                , when (state.calendar.problem /= "") (span [ class "dg-next-move-calendar-entry" ] [ text ("⚠ Google Calendar: " ++ state.calendar.problem) ])
                ]
    in
    if List.isEmpty parts then
        text ""

    else
        div [ class "dg-next-move-calendar" ] parts


untilNext : State -> Maybe String
untilNext state =
    Maybe.map (\( _, start ) -> "until " ++ start) state.calendar.next


{-| The time to mark as chosen: "until the next commitment" is no choice once there is none.
-}
shownTime : State -> String -> String
shownTime state available =
    if available == "next" && state.calendar.next == Nothing then
        "1h"

    else
        available


{-| Any mode, then those in use; nothing to choose while no Action has one.
-}
modeChoices : State -> String -> List ( String, String )
modeChoices state current =
    let
        known =
            if current == "" || List.member current state.modes then
                state.modes

            else
                current :: state.modes
    in
    if List.isEmpty known then
        []

    else
        ( "", "Any" ) :: List.map (\mode -> ( mode, Mode.label mode )) known


{-| The contexts in use, and any chosen before that no open Action has any more.
-}
contextChoices : State -> List String -> List String
contextChoices state chosen =
    state.contexts ++ List.filter (\context -> not (List.member context state.contexts)) chosen


{-| "Any", then a switch for each context, since more than one can be possible at once.
-}
contextButtons : State -> List String -> (List String -> Msg) -> List (Html Msg)
contextButtons state chosen choose =
    let
        flipped context =
            if List.member context chosen then
                List.filter ((/=) context) chosen

            else
                chosen ++ [ context ]
    in
    pressButton (List.isEmpty chosen) (choose []) [ text "Any" ]
        :: List.map (\context -> pressButton (List.member context chosen) (choose (flipped context)) [ text context ]) (contextChoices state chosen)


timePhrase : State -> String -> String
timePhrase state available =
    case available of
        "next" ->
            untilNext state |> Maybe.withDefault "an hour"

        "15m" ->
            "15 minutes"

        "2h" ->
            "two hours"

        "open" ->
            "open-ended time"

        _ ->
            "an hour"


availableChoices : State -> List ( String, String )
availableChoices state =
    (case state.calendar.next of
        Just ( _, start ) ->
            [ ( "next", "Until " ++ start ) ]

        Nothing ->
            []
    )
        ++ [ ( "15m", "15 min" ), ( "1h", "1 hour" ), ( "2h", "2 hours" ), ( "open", "Open-ended" ) ]


{-| The model's column, unless it would only say that it can't be had here (the phone, a quick
look not asked about on a device without the sign-in).
-}
showsModelColumn : Model -> Session -> Bool
showsModelColumn model session =
    model.state.planReady || session.ranking /= "none" || not (String.isEmpty session.rankingNote)


doLabel : Suggestion -> Bool -> String
doLabel suggestion chosen =
    if chosen then
        "Open again"

    else
        case suggestion.bucket of
            "body" ->
                "I'll do this"

            _ ->
                "Start"


groups : List Suggestion -> List ( String, List Suggestion )
groups suggestions =
    let
        order =
            List.foldl
                (\suggestion seen ->
                    if List.member suggestion.label seen then
                        seen

                    else
                        seen ++ [ suggestion.label ]
                )
                []
                suggestions

        byLabel : Dict String (List Suggestion)
        byLabel =
            List.foldr (\suggestion -> Dict.update suggestion.label (\found -> Just (suggestion :: Maybe.withDefault [] found))) Dict.empty suggestions
    in
    List.map (\label -> ( label, Dict.get label byLabel |> Maybe.withDefault [] )) order


groupView : Session -> ( String, List Suggestion ) -> Html Msg
groupView session ( label, suggestions ) =
    section [ class "dg-next-move-group" ]
        [ h3 [] [ text label ]
        , ul [ class "dg-next-move-options" ] (List.map (optionRow session "") suggestions)
        ]


when : Bool -> a -> Maybe a
when condition label =
    if condition then
        Just label

    else
        Nothing


minutesAgoText : Int -> String
minutesAgoText minutes =
    if minutes < 1 then
        "just now"

    else
        Ui.plural minutes "minute" ++ " ago"



-- DECODING


stateDecoder : Decoder State
stateDecoder =
    Decode.map8 State
        (Decode.field "today"
            (Decode.list
                (Decode.map3 TodayLine
                    (Decode.field "kind" Decode.string)
                    (Decode.field "text" Decode.string)
                    (Decode.field "detail" Decode.string)
                )
            )
        )
        (Decode.field "recent"
            (Decode.nullable
                (Decode.map2 (\answers minutesAgo -> { answers = answers, minutesAgo = minutesAgo })
                    (Decode.field "answers" answersDecoder)
                    (Decode.field "minutesAgo" Decode.int)
                )
            )
        )
        (Decode.field "planReady" Decode.bool)
        (Decode.field "session" (Decode.nullable sessionDecoder))
        (Decode.field "calendar"
            (Decode.map3 Calendar
                (Decode.field "now" (Decode.nullable (Decode.map2 Tuple.pair (Decode.field "title" Decode.string) (Decode.field "until" Decode.string))))
                (Decode.field "next" (Decode.nullable (Decode.map2 Tuple.pair (Decode.field "title" Decode.string) (Decode.field "at" Decode.string))))
                (Decode.field "problem" Decode.string)
            )
        )
        (Decode.field "modes" (Decode.list Decode.string))
        (Decode.field "contexts" (Decode.list Decode.string))
        (Decode.field "fillIn"
            (Decode.nullable
                (Decode.map2 FillIn
                    (Decode.field "detail" Decode.string)
                    (Decode.field "count" Decode.int)
                )
            )
        )


answersDecoder : Decoder CheckInAnswers
answersDecoder =
    Decode.succeed CheckInAnswers
        |> andMap (Decode.field "energy" Decode.int)
        |> andMap (Decode.field "tiredness" Decode.int)
        |> andMap (Decode.field "mood" Decode.int)
        |> andMap (Decode.field "stress" Decode.int)
        |> andMap (Decode.field "available" Decode.string)
        |> andMap (Decode.field "hungry" Decode.bool)
        |> andMap (Decode.field "thirsty" Decode.bool)
        |> andMap (Decode.field "restless" Decode.bool)
        |> andMap (Decode.field "mode" Decode.string)
        |> andMap (Decode.field "contexts" (Decode.list Decode.string))
        |> andMap (Decode.field "note" Decode.string)
        |> andMap (Decode.field "away" (Decode.list Decode.string))


sessionDecoder : Decoder Session
sessionDecoder =
    Decode.succeed Session
        |> andMap (Decode.field "checkInId" Decode.string)
        |> andMap (Decode.field "quick" Decode.bool)
        |> andMap (Decode.field "calm" Decode.bool)
        |> andMap (Decode.field "level" Decode.string)
        |> andMap (Decode.field "answers" answersDecoder)
        |> andMap (Decode.field "health" (Decode.list Decode.string))
        |> andMap (Decode.field "poorNight" (Decode.nullable Decode.int))
        |> andMap (Decode.field "ranking" Decode.string)
        |> andMap (Decode.field "rankingNote" Decode.string)
        |> andMap (Decode.field "picks" (Decode.list (Decode.map2 Pick (Decode.field "id" Decode.string) (Decode.field "reason" Decode.string))))
        |> andMap (Decode.field "modelSlice" (Decode.nullable sliceDecoder))
        |> andMap
            (Decode.field "wildcard"
                (Decode.nullable (Decode.map2 Wildcard (Decode.field "title" Decode.string) (Decode.field "reason" Decode.string)))
            )
        |> andMap (Decode.field "suggestions" (Decode.list suggestionDecoder))
        |> andMap (Decode.field "chosen" Decode.string)
        |> andMap (Decode.field "dismissed" (Decode.list Decode.string))


suggestionDecoder : Decoder Suggestion
suggestionDecoder =
    Decode.succeed Suggestion
        |> andMap (Decode.field "id" Decode.string)
        |> andMap (Decode.field "bucket" Decode.string)
        |> andMap (Decode.field "label" Decode.string)
        |> andMap (Decode.field "title" Decode.string)
        |> andMap (Decode.field "minutes" Decode.int)
        |> andMap (Decode.field "slice" Decode.int)
        |> andMap (Decode.field "energy" Decode.string)
        |> andMap (Decode.field "facts" (Decode.list Decode.string))
        |> andMap (Decode.field "project" Decode.string)
        |> andMap (Decode.field "context" Decode.string)
        |> andMap (Decode.field "mode" Decode.string)
        |> andMap (Decode.field "focus" Decode.bool)
        |> andMap (Decode.field "focusProject" Decode.string)
        |> andMap (Decode.field "along" Decode.bool)
        |> andMap (Decode.field "place" Decode.string)
        |> andMap (Decode.field "path" Decode.string)
        |> andMap (Decode.oneOf [ Decode.field "cover" Decode.string, Decode.succeed "" ])


sliceDecoder : Decoder Slice
sliceDecoder =
    Decode.map2 Slice
        (Decode.field "minutes" Decode.int)
        (Decode.field "line" Decode.string)


andMap : Decoder a -> Decoder (a -> b) -> Decoder b
andMap =
    Decode.map2 (|>)


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "next-move" ->
                        Decode.map StateEvent (Decode.field "nextMove" stateDecoder)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )
