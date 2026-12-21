port module NextMove exposing (main)

{-| "What to do next?": suggestions for the next move in two columns: the rules' order, shown at
once and never moved, and the ChatGPT plan's picks beside it once it answers. It opens on a quick
look (energy and time are the only choices, the rest is the last check-in's), so something worth
doing shows before anything is asked; "Tell me more" opens the full check-in (energy, tiredness,
mood, stress, time available, hungry / thirsty / restless).
The host gathers them from fixed buckets and keeps the check-ins; this view only asks and shows.
-}

import Browser
import Dict exposing (Dict)
import Gtd.Command exposing (CheckInAnswers)
import Gtd.Command.NextMove as Command exposing (Command)
import Gtd.Ui as Ui
import Html exposing (Html, button, div, h2, h3, header, li, p, section, span, strong, text, textarea, ul)
import Html.Attributes exposing (attribute, class, classList, id, placeholder, rows, value)
import Html.Events exposing (onClick, onInput)
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Kit.Host as Host exposing (Requests)
import Kit.Ui as Ui


port nextMoveToHost : Encode.Value -> Cmd msg


port nextMoveFromHost : (Decode.Value -> msg) -> Sub msg



-- STATE FROM THE HOST


type alias Suggestion =
    { id : String
    , bucket : String
    , label : String
    , title : String
    , minutes : Int
    , energy : String
    , facts : List String
    , project : String
    , context : String
    , focus : Bool
    }


type alias Wildcard =
    { title : String, reason : String }


type alias Pick =
    { id : String, reason : String }


type alias Slice =
    { minutes : Int, line : String }


{-| One check-in's suggestions. `suggestions` are in the rules' order and never move while the
session is shown; the model's picks point into them and are shown in a column of their own.
-}
type alias Session =
    { checkInId : String
    , quick : Bool
    , calm : Bool
    , level : String
    , answers : CheckInAnswers
    , health : List String
    , ranking : String
    , rankingNote : String
    , ruleSlice : Slice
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
    }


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
    , requests : Requests ()
    , error : Maybe String
    }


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
    | SetNote String
    | Submit
    | SameAsBefore
    | ToggleAll
    | Send Command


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
            ( { state = state, form = startingForm state, showAll = False, requests = Host.noRequests, error = Nothing }, Cmd.none )

        Err error ->
            ( { state = emptyState, form = defaultAnswers, showAll = False, requests = Host.noRequests, error = Just (Decode.errorToString error) }, Cmd.none )


emptyState : State
emptyState =
    { today = [], recent = Nothing, planReady = False, session = Nothing }


defaultAnswers : CheckInAnswers
defaultAnswers =
    { energy = 3, tiredness = 3, mood = 3, stress = 3, available = "1h", hungry = False, thirsty = False, restless = False, note = "", away = [] }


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

        SetNote note ->
            ( { model | form = { form | note = note } }, Cmd.none )

        Submit ->
            send (Command.CheckIn model.form) { model | showAll = False }

        SameAsBefore ->
            case model.state.recent of
                Just recent ->
                    send (Command.CheckIn recent.answers) { model | showAll = False }

                Nothing ->
                    ( model, Cmd.none )

        ToggleAll ->
            ( { model | showAll = not model.showAll }, Cmd.none )

        Send command ->
            send command model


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
                ( { model | state = state, form = form }, Cmd.none )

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



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "dg-view dg-next-move-view" ]
        [ header [ class "dg-view-header" ]
            [ div [] [ h2 [] [ text "What to do next?" ] ]
            , case model.state.session of
                Just session ->
                    button [ class "dg-next-move-new", onClick (Send Command.NewCheckIn) ]
                        [ text
                            (if session.quick then
                                "Tell me more"

                             else
                                "New check-in"
                            )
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
                    pressButton (form.available == key) (SetAvailable key) [ text label ]
                )
                availableChoices
            )
        , choiceRow "body"
            "Right now I'm…"
            [ pressButton form.hungry (Flip Hungry) [ text "Hungry" ]
            , pressButton form.thirsty (Flip Thirsty) [ text "Thirsty" ]
            , pressButton form.restless (Flip Restless) [ text "Restless" ]
            ]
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
        [ span [ class "dg-next-move-end" ] [ text low ]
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
        open =
            List.filter (\suggestion -> not (List.member suggestion.id session.dismissed)) session.suggestions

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
        [ if session.quick then
            quickChoices session

          else
            checkInSummary session
        , calmSwitch session
        , div [ class "dg-next-move-columns" ]
            [ rulesColumn session top
            , if not session.calm && showsModelColumn model session then
                modelColumn model session open

              else
                text ""
            ]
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
        , alreadyToday model.state.today
        ]


{-| "Too much": the list itself can be the trouble, so one press leaves three small things. The
host picks them (`calmRank`); pressed again, the rules' column is back as it was.
-}
calmSwitch : Session -> Html Msg
calmSwitch session =
    div [ class "dg-next-move-calm" ]
        [ button
            [ class "dg-flat-button dg-next-move-calm-toggle"
            , attribute "aria-pressed" (Ui.boolAttribute session.calm)
            , onClick (Send (Command.Calm (not session.calm)))
            ]
            [ text
                (if session.calm then
                    "Show all suggestions again"

                 else
                    "Too much? Show just three small things"
                )
            ]
        ]


{-| What was done today, under the suggestions. On a day with nothing yet there is nothing here,
not a line saying so.
-}
alreadyToday : List TodayLine -> Html Msg
alreadyToday lines =
    if List.isEmpty lines then
        text ""

    else
        section [ class "dg-next-move-today", attribute "aria-labelledby" "dg-next-move-today-heading" ]
            [ h3 [ class "dg-next-move-today-heading", id "dg-next-move-today-heading" ] [ text "Already today" ]
            , ul [ class "dg-next-move-today-lines" ]
                (List.map
                    (\line ->
                        li [ class ("dg-next-move-today-line is-" ++ line.kind) ]
                            [ span [ class "dg-next-move-today-text" ] [ text line.text ]
                            , if String.isEmpty line.detail then
                                text ""

                              else
                                span [ class "dg-next-move-today-detail" ] [ text line.detail ]
                            ]
                    )
                    lines
                )
            ]


checkInSummary : Session -> Html Msg
checkInSummary session =
    let
        answers =
            session.answers

        body =
            List.filterMap identity
                [ when answers.hungry "hungry"
                , when answers.thirsty "thirsty"
                , when answers.restless "restless"
                ]
    in
    div [ class "dg-next-move-summary" ]
        (List.map (\line -> span [ class "dg-next-move-chip" ] [ text line ])
            ([ "Energy " ++ String.fromInt answers.energy
             , "Tiredness " ++ String.fromInt answers.tiredness
             , "Mood " ++ String.fromInt answers.mood
             , "Stress " ++ String.fromInt answers.stress
             , availableText answers.available
             ]
                ++ body
            )
            ++ List.map (\line -> span [ class "dg-next-move-chip is-health" ] [ text line ]) session.health
        )


{-| The quick look's only questions, above suggestions already shown: each press gathers them again.
-}
quickChoices : Session -> Html Msg
quickChoices session =
    let
        look energy available =
            Send (Command.QuickLook { energy = energy, available = available })
    in
    div [ class "dg-next-move-quick" ]
        [ choiceRow "quick-energy"
            "Energy"
            (List.map
                (\( key, label ) -> pressButton (session.level == key) (look key session.answers.available) [ text label ])
                [ ( "low", "Low" ), ( "normal", "Normal" ), ( "high", "High" ) ]
            )
        , choiceRow "quick-time"
            "Time"
            (List.map
                (\( key, label ) -> pressButton (session.answers.available == key) (look session.level key) [ text label ])
                availableChoices
            )
        ]


availableChoices : List ( String, String )
availableChoices =
    [ ( "15m", "15 min" ), ( "1h", "1 hour" ), ( "2h", "2 hours" ), ( "open", "Open-ended" ) ]


{-| The model's column, unless it would only say that it can't be had here (the phone, a quick
look not asked about on a device without the sign-in).
-}
showsModelColumn : Model -> Session -> Bool
showsModelColumn model session =
    model.state.planReady || session.ranking /= "none" || not (String.isEmpty session.rankingNote)


{-| A column of suggestions under its heading; the heading names it for screen readers too.
-}
column : String -> String -> List (Html Msg) -> Html Msg
column key heading content =
    let
        headingId =
            "dg-next-move-column-" ++ key
    in
    section [ class ("dg-next-move-column is-" ++ key), attribute "aria-labelledby" headingId ]
        (h3 [ class "dg-next-move-column-heading", id headingId ] [ text heading ] :: content)


sliceLine : Slice -> Html Msg
sliceLine slice =
    p [ class "dg-next-move-slice" ]
        [ span [ class "dg-next-move-slice-minutes" ] [ text ("⏱ " ++ String.fromInt slice.minutes ++ " min") ]
        , text slice.line
        ]


{-| The rules' first five, drawn at once and never reordered: only setting one aside or a new
check-in changes it.
-}
rulesColumn : Session -> List Suggestion -> Html Msg
rulesColumn session top =
    column "rules"
        (if session.calm then
            "Just these"

         else
            "By the rules"
        )
        (if List.isEmpty top then
            [ Ui.emptyState Ui.Calm "Nothing left to suggest" "Everything was set aside. Check in again, or rest for a moment." ]

         else
            [ sliceLine session.ruleSlice
            , ul [ class "dg-next-move-cards" ]
                (List.indexedMap (\index suggestion -> card session { first = index == 0, reason = "", ruleRank = Nothing } suggestion) top)
            ]
        )


{-| ChatGPT's picks, its time slice and its own idea; while it is asked, a line saying so.
-}
modelColumn : Model -> Session -> List Suggestion -> Html Msg
modelColumn model session open =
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

        rulePlace : Dict String Int
        rulePlace =
            Dict.fromList (List.indexedMap (\index suggestion -> ( suggestion.id, index + 1 )) open)

        byId : Dict String Suggestion
        byId =
            Dict.fromList (List.map (\suggestion -> ( suggestion.id, suggestion )) open)

        picked =
            List.filterMap (\pick -> Dict.get pick.id byId |> Maybe.map (\suggestion -> ( suggestion, pick.reason ))) session.picks

        wildcard =
            session.wildcard
                |> Maybe.andThen
                    (\idea ->
                        if List.member "wildcard" session.dismissed then
                            Nothing

                        else
                            Just idea
                    )
    in
    column "model"
        "ChatGPT's picks"
        (case session.ranking of
            "asking" ->
                [ p [ class "dg-next-move-model-note is-asking" ] [ text "Asking ChatGPT… its picks appear here." ] ]

            "model" ->
                [ Ui.maybeView session.modelSlice sliceLine
                , if List.isEmpty picked && wildcard == Nothing then
                    p [ class "dg-next-move-model-note" ] [ text "Everything it picked was set aside." ]

                  else
                    ul [ class "dg-next-move-cards" ]
                        (List.indexedMap
                            (\index ( suggestion, reason ) ->
                                card session { first = index == 0, reason = reason, ruleRank = Dict.get suggestion.id rulePlace } suggestion
                            )
                            picked
                            ++ (case wildcard of
                                    Just idea ->
                                        [ wildcardCard session idea ]

                                    Nothing ->
                                        []
                               )
                        )
                , div [ class "dg-next-move-model-foot" ] [ againButton ]
                ]

            _ ->
                [ p [ class "dg-next-move-model-note" ] [ text session.rankingNote ]
                , againButton
                ]
        )


{-| How a card is drawn in its column: the first gets the main button, the model's carry its
reason and where the rules put the same suggestion.
-}
type alias CardPlace =
    { first : Bool, reason : String, ruleRank : Maybe Int }


card : Session -> CardPlace -> Suggestion -> Html Msg
card session place suggestion =
    let
        first =
            place.first

        chosen =
            session.chosen == suggestion.id
    in
    li
        [ classList
            [ ( "dg-next-move-card", True )
            , ( "is-first", first )
            , ( "is-chosen", chosen )
            , ( "dg-in-focus", suggestion.focus )
            ]
        ]
        [ div [ class "dg-next-move-card-head" ]
            [ span [ class "dg-next-move-bucket" ] [ text suggestion.label ]
            , Ui.maybeView place.ruleRank (\rank -> span [ class "dg-next-move-rule-rank" ] [ text ("#" ++ String.fromInt rank ++ " by the rules") ])
            , if chosen then
                span [ class "dg-next-move-chosen" ] [ text "✓ Chosen" ]

              else
                text ""
            ]
        , div [ class "dg-next-move-title-line" ]
            [ strong [ class "dg-next-move-title" ] [ text suggestion.title ]
            , Ui.focusBadge suggestion.focus
            ]
        , if String.isEmpty suggestion.project then
            text ""

          else
            div [ class "dg-next-move-project" ] (Ui.projectLines (String.split " > " suggestion.project))
        , detailsLine suggestion
        , if String.isEmpty place.reason then
            text ""

          else
            p [ class "dg-next-move-reason" ] [ text place.reason ]
        , div [ class "dg-next-move-card-actions" ]
            [ button
                [ classList [ ( "mod-cta", first && not chosen ) ]
                , onClick (Send (Command.Take { checkInId = session.checkInId, id = suggestion.id }))
                ]
                [ text (doLabel suggestion chosen) ]
            , if chosen then
                text ""

              else
                button
                    [ class "dg-flat-button dg-next-move-dismiss"
                    , onClick (Send (Command.Dismiss { checkInId = session.checkInId, id = suggestion.id }))
                    ]
                    [ text "Not now" ]
            ]
        ]


wildcardCard : Session -> Wildcard -> Html Msg
wildcardCard session wildcard =
    let
        chosen =
            session.chosen == "wildcard"
    in
    li [ classList [ ( "dg-next-move-card", True ), ( "is-wildcard", True ), ( "is-chosen", chosen ) ] ]
        [ div [ class "dg-next-move-card-head" ]
            [ span [ class "dg-next-move-bucket" ] [ text "Something else" ]
            , if chosen then
                span [ class "dg-next-move-chosen" ] [ text "✓ Chosen" ]

              else
                text ""
            ]
        , div [ class "dg-next-move-title-line" ] [ strong [ class "dg-next-move-title" ] [ text wildcard.title ] ]
        , if String.isEmpty wildcard.reason then
            text ""

          else
            p [ class "dg-next-move-reason" ] [ text wildcard.reason ]
        , if chosen then
            text ""

          else
            div [ class "dg-next-move-card-actions" ]
                [ button [ onClick (Send (Command.Take { checkInId = session.checkInId, id = "wildcard" })) ] [ text "I'll do this" ]
                , button
                    [ class "dg-flat-button dg-next-move-dismiss"
                    , onClick (Send (Command.Dismiss { checkInId = session.checkInId, id = "wildcard" }))
                    ]
                    [ text "Not now" ]
                ]
        ]


detailsLine : Suggestion -> Html Msg
detailsLine suggestion =
    let
        parts =
            List.concat
                [ if suggestion.minutes > 0 then
                    [ [ text ("⏱ " ++ String.fromInt suggestion.minutes ++ " min") ] ]

                  else
                    []
                , if String.isEmpty suggestion.context then
                    []

                  else
                    [ Ui.contextLabel suggestion.context ]
                , case suggestion.energy of
                    "low" ->
                        [ [ text "low energy" ] ]

                    "high" ->
                        [ [ text "high energy" ] ]

                    _ ->
                        []
                , List.map (\fact -> [ text fact ]) suggestion.facts
                ]
    in
    if List.isEmpty parts then
        text ""

    else
        div [ class "dg-next-move-details" ] (List.map (span []) parts)


doLabel : Suggestion -> Bool -> String
doLabel suggestion chosen =
    if chosen then
        "Open again"

    else
        case suggestion.bucket of
            "body" ->
                "I'll do this"

            _ ->
                "Do this"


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
        , ul [ class "dg-next-move-rows" ]
            (List.map
                (\suggestion ->
                    li [ classList [ ( "dg-next-move-row-item", True ), ( "is-chosen", session.chosen == suggestion.id ) ] ]
                        [ div [ class "dg-next-move-row-main" ]
                            [ span [] [ text suggestion.title ]
                            , detailsLine suggestion
                            ]
                        , button [ onClick (Send (Command.Take { checkInId = session.checkInId, id = suggestion.id })) ]
                            [ text (doLabel suggestion (session.chosen == suggestion.id)) ]
                        ]
                )
                suggestions
            )
        ]


when : Bool -> String -> Maybe String
when condition label =
    if condition then
        Just label

    else
        Nothing


availableText : String -> String
availableText available =
    case available of
        "15m" ->
            "15 min free"

        "2h" ->
            "2 hours free"

        "open" ->
            "open-ended"

        _ ->
            "1 hour free"


minutesAgoText : Int -> String
minutesAgoText minutes =
    if minutes < 1 then
        "just now"

    else
        Ui.plural minutes "minute" ++ " ago"



-- DECODING


stateDecoder : Decoder State
stateDecoder =
    Decode.map4 State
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
        |> andMap (Decode.field "ranking" Decode.string)
        |> andMap (Decode.field "rankingNote" Decode.string)
        |> andMap (Decode.field "ruleSlice" sliceDecoder)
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
        |> andMap (Decode.field "energy" Decode.string)
        |> andMap (Decode.field "facts" (Decode.list Decode.string))
        |> andMap (Decode.field "project" Decode.string)
        |> andMap (Decode.field "context" Decode.string)
        |> andMap (Decode.field "focus" Decode.bool)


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
