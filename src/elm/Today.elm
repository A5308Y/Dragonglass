port module Today exposing (main)

{-| Where things stand: whether anything waits for a decision, what is meant for today, what can be
done where, and every other view with what it is for. A Sitting starts here with one tap, on the
Action suggested for it, and stands in place of the rest until it is over. "Decide now" asks the open decisions one at a
time, each answered with one tap; once they are through, everything has its place and Today says so.
Before that it asks once a day whether the physical inbox is empty, which only the user can see.
The host finds the decisions (`src/domain/decisions.ts`) and carries them out; this only asks.
-}

import Browser
import Browser.Dom as Dom
import Dict exposing (Dict)
import Gtd.Command.Today as Command exposing (Command)
import Gtd.PhotoText as PhotoText exposing (PhotoText)
import Gtd.Ui as Ui
import Html exposing (Html, button, div, footer, h2, h3, header, img, input, li, ol, p, section, span, strong, text, ul)
import Html.Attributes exposing (attribute, class, classList, disabled, id, placeholder, type_, value)
import Html.Events exposing (onClick, onInput)
import Html.Keyed as Keyed
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Kit.Host as Host exposing (Requests)
import Kit.Ui as Ui
import Process
import Task
import Time


port todayToHost : Encode.Value -> Cmd msg


port todayFromHost : (Decode.Value -> msg) -> Sub msg



-- STATE FROM THE HOST


type alias Option =
    { choice : String, label : String, hint : String, needsWords : Bool }


type alias Decision =
    { key : String, kind : String, source : String, title : String, words : String, options : List Option }


type alias Entry =
    { id : String, title : String, focus : Bool, detail : String, imageUrl : String }


{-| A Project in focus that can't move: what it waits for, or no Action when a next step is missing.
-}
type alias Stalled =
    { projectId : String, actionId : String, title : String, detail : String }


type alias Slot =
    { time : String, title : String, minutes : Int, free : Bool }


type alias Fixed =
    { time : String, title : String, when : String }


type alias View =
    { view : String, name : String, about : String, dot : Bool }


{-| Missing altogether while they are gathered.
-}
type alias Suggestions =
    { sitting : Maybe { id : String, actionId : String, title : String, focus : Bool, detail : String, imageUrl : String, minutes : Int }
    , other : Maybe { id : String, actionId : String, title : String, focus : Bool, detail : String, imageUrl : String, kind : String }

    -- In place of the other one when no easy Action is open.
    , upkeep : Maybe { step : String, title : String, detail : String }

    -- In place of both when it is time to clean something.
    , cleanup : Maybe Cleanup

    -- The check-in says that something easy fits now.
    , easyFits : Bool

    -- The sleep score they are light for, until the person says how they are.
    , poorNight : Maybe Int
    }


type alias Cleanup =
    { spot : String, detail : String }


type alias Sitting =
    { title : String
    , project : String
    , onAction : Bool
    , plannedMinutes : Int
    , focusedBefore : Float
    , resumedAtMs : Maybe Int
    , nowMs : Int
    , until : String
    }


{-| Today's answer about the physical inbox.
-}
type PhysicalInbox
    = Unasked
    | Emptied
    | LeftForTomorrow


type alias State =
    { read : Bool
    , physicalInbox : PhysicalInbox
    , decisions : List Decision
    , minutes : Int
    , putOff : Int
    , note : { from : String, text : String }
    , mailItemId : String
    , picture : Picture
    , savingPhotos : Int
    , log : List ( String, String )
    , canUndo : Bool
    , forToday : List Entry
    , stalled : List Stalled
    , horizon : Maybe (List Slot)
    , fixed : List Fixed
    , suggestions : Maybe Suggestions

    -- When the last check-in of today was, or empty.
    , checkedIn : String
    , sitting : Maybe Sitting
    , calendarProblem : String
    , contexts : List ( String, Int )
    , review : { due : Int, done : Int, total : Int }
    , overview : { due : Bool, daysAgo : Int }
    , guide : List ( String, List View )
    }



-- MODEL


type Screen
    = Today
    | Decide
      -- Going through the physical inbox.
    | Tray


{-| The choice that asks for words and a context, while they are given.
-}
type alias Wording =
    { choice : String

    -- A context typed instead of tapped.
    , elsewhere : Maybe String
    , words : String
    }


{-| The photo asked about, if it is one; `text` is what was read from it before.
-}
type alias Picture =
    { url : String, path : String, itemId : String, readable : Bool, text : String }


type alias Model =
    { state : State
    , screen : Screen
    , wording : Maybe Wording
    , draft : String

    -- What is in hand from the physical inbox, and what went to the Inbox from there.
    , inHand : String
    , noted : List String
    , photos : Int

    -- What was read from photos while this is open, as corrected, by Item.
    , photoTexts : Dict String PhotoText

    -- A new question takes no answer for a moment, so a double tap can't answer two.
    , ready : Bool
    , asked : Int

    -- For the running Sitting: the clock, whether it is being stopped early, and whether the rest of Today is shown.
    , nowMs : Int
    , stopping : Bool
    , aside : Bool

    -- "All clear" came while this was open, not before.
    , justCleared : Bool
    , closed : Bool
    , requests : Requests Pending
    , error : Maybe String
    }


type Pending
    = Deciding
    | Capturing
    | Noting String
    | AddingPhotos
    | ReadingPhoto String
    | Answering
    | Starting
    | Finishing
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
    | SetInHand String
    | Note
    | AnswerTray Bool
    | AddPhotos
    | ReadPhotoText String
    | PhotoTextChanged String String
    | Send Command
    | StartSitting { actionId : String, minutes : Int }
    | FinishSitting Bool
    | StopSitting
    | KeepGoing
    | SetAside Bool
    | Tick Time.Posix
    | Ready Int
    | NoOp


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init, update = update, subscriptions = subscriptions, view = view }


subscriptions : Model -> Sub Msg
subscriptions model =
    if model.closed then
        Sub.none

    else
        Sub.batch
            [ todayFromHost GotHost
            , if Maybe.andThen .resumedAtMs model.state.sitting == Nothing then
                Sub.none

              else
                Time.every 1000 Tick
            ]


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    let
        model state error =
            { state = state, screen = Today, wording = Nothing, draft = "", inHand = "", noted = [], photos = 0, photoTexts = Dict.empty, ready = True, asked = 0, nowMs = sittingNow 0 state, stopping = False, aside = False, justCleared = False, closed = False, requests = Host.noRequests, error = error }
    in
    case Decode.decodeValue stateDecoder flags of
        Ok state ->
            ( model state Nothing, Cmd.none )

        Err error ->
            ( model emptyState (Just (Decode.errorToString error)), Cmd.none )


emptyState : State
emptyState =
    { read = False
    , physicalInbox = Unasked
    , decisions = []
    , minutes = 0
    , putOff = 0
    , note = { from = "", text = "" }
    , mailItemId = ""
    , picture = { url = "", path = "", itemId = "", readable = False, text = "" }
    , savingPhotos = 0
    , log = []
    , canUndo = False
    , forToday = []
    , stalled = []
    , horizon = Nothing
    , fixed = []
    , suggestions = Nothing
    , checkedIn = ""
    , sitting = Nothing
    , calendarProblem = ""
    , contexts = []
    , review = { due = 0, done = 0, total = 0 }
    , overview = { due = False, daysAgo = -1 }
    , guide = []
    }



-- UPDATE


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            receiveHost value model

        Show screen ->
            ( { model | screen = screen, wording = Nothing, noted = [], photos = 0, error = Nothing, ready = True }
            , focus
                (case screen of
                    Today ->
                        "dg-day-headline"

                    Decide ->
                        "dg-decide-title"

                    Tray ->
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

        SetInHand words ->
            ( { model | inHand = words }, Cmd.none )

        Note ->
            if String.isEmpty (String.trim model.inHand) then
                ( model, Cmd.none )

            else
                -- The field is free for the next one at once.
                send (Noting (String.trim model.inHand)) (Command.Capture (String.trim model.inHand)) { model | inHand = "" }
                    |> Tuple.mapSecond (\sent -> Cmd.batch [ sent, focus "dg-tray-words" ])

        ReadPhotoText itemId ->
            send (ReadingPhoto itemId)
                (Command.ReadPhotoText itemId)
                { model | photoTexts = Dict.insert itemId PhotoText.Reading model.photoTexts }

        PhotoTextChanged itemId words ->
            send Other
                (Command.KeepPhotoText itemId words)
                { model | photoTexts = Dict.insert itemId (PhotoText.Known words) model.photoTexts }

        AddPhotos ->
            send AddingPhotos Command.AddPhotos model

        AnswerTray empty ->
            if model.ready && not (List.member Answering (Host.pending model.requests)) then
                send Answering (Command.AnswerPhysicalInbox { empty = empty, words = String.trim model.inHand }) model

            else
                ( model, Cmd.none )

        Send command ->
            send Other command model

        StartSitting fields ->
            if model.ready && not (List.member Starting (Host.pending model.requests)) then
                send Starting (Command.StartSitting fields) model

            else
                ( model, Cmd.none )

        FinishSitting done ->
            if model.ready && not (List.member Finishing (Host.pending model.requests)) then
                send Finishing (Command.FinishSitting done) model

            else
                ( model, Cmd.none )

        StopSitting ->
            ( { model | stopping = True }, focus "dg-day-sitting" )

        KeepGoing ->
            send Other Command.ResumeSitting { model | stopping = False }

        SetAside aside ->
            ( { model | aside = aside }
            , focus
                (if aside then
                    "dg-day-headline"

                 else
                    "dg-day-sitting"
                )
            )

        Tick now ->
            ( { model | nowMs = Time.posixToMillis now }, Cmd.none )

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


{-| Takes answers again after a moment, unless another question came up meanwhile.
-}
readySoon : Int -> Cmd Msg
readySoon asked =
    Process.sleep 350 |> Task.perform (\_ -> Ready asked)


focus : String -> Cmd Msg
focus target =
    Dom.focus target |> Task.attempt (\_ -> NoOp)


type HostEvent
    = StateEvent State
    | Replied Host.Outcome


sittingNow : Int -> State -> Int
sittingNow before state =
    state.sitting |> Maybe.map .nowMs |> Maybe.withDefault before


{-| Only the clock runs on its own, so a closing tab stops that.
-}
receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    if Host.isClosing value then
        ( { model | closed = True }, Cmd.none )

    else
        case Decode.decodeValue hostEventDecoder value of
            Ok (StateEvent state) ->
                let
                    first =
                        List.head >> Maybe.map .key

                    running =
                        state.sitting /= Nothing

                    began =
                        running /= (model.state.sitting /= Nothing)

                    next =
                        { model
                            | state = state
                            , nowMs = sittingNow model.nowMs state
                            , stopping = model.stopping && running
                            , aside = model.aside && running
                            , justCleared = isAllClear state && (model.justCleared || (model.state.read && not (isAllClear model.state)))
                        }
                in
                if first state.decisions == first model.state.decisions then
                    if began then
                        -- Another screen stands where the finger is, so it takes no answer for a moment either.
                        ( { next | ready = False, asked = model.asked + 1 }
                        , readySoon (model.asked + 1)
                        )

                    else
                        ( next, Cmd.none )

                else
                    ( { next | wording = Nothing, ready = False, asked = model.asked + 1 }
                    , Cmd.batch
                        [ readySoon (model.asked + 1)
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
                case ( outcome.result, pending ) of
                    ( result, Just (ReadingPhoto itemId) ) ->
                        ( { next | photoTexts = Dict.insert itemId (PhotoText.received result) next.photoTexts }, Cmd.none )

                    ( Err message, _ ) ->
                        ( { next
                            | error = Just message
                            , ready = True
                            , inHand =
                                case pending of
                                    Just (Noting words) ->
                                        -- Beside what was typed since.
                                        String.trim (words ++ " " ++ model.inHand)

                                    _ ->
                                        model.inHand
                          }
                        , Cmd.none
                        )

                    ( Ok answer, _ ) ->
                        case pending of
                            Just Capturing ->
                                ( { next | draft = "" }, Cmd.none )

                            Just (Noting words) ->
                                ( { next | noted = model.noted ++ [ words ] }, Cmd.none )

                            Just AddingPhotos ->
                                ( { next | photos = model.photos + Result.withDefault 0 (Decode.decodeValue Decode.int answer) }, Cmd.none )

                            Just Answering ->
                                ( { next | screen = Today, inHand = "", noted = [] }, focus "dg-day-headline" )

                            Just Starting ->
                                ( next, focus "dg-day-sitting" )

                            Just Finishing ->
                                ( next, focus "dg-day-headline" )

                            Just Deciding ->
                                -- An answer that leads elsewhere, such as "Open the Project", leaves the question as it was.
                                ( next, readySoon model.asked )

                            _ ->
                                ( next, Cmd.none )

            Err error ->
                ( { model | error = Just (Decode.errorToString error) }, Cmd.none )



-- VIEW


view : Model -> Html Msg
view model =
    div
        [ class "dg-view dg-day-view"
        , attribute "data-dg-decisions"
            (if model.screen == Decide then
                String.fromInt (List.length model.state.decisions)

             else
                ""
            )
        , attribute "data-dg-clear"
            (if model.screen /= Today || not (isAllClear model.state) then
                ""

             else if model.justCleared then
                "sunrise"

             else
                "clear"
            )
        ]
        (case model.screen of
            Today ->
                [ case ( model.state.sitting, model.aside ) of
                    ( Just sitting, False ) ->
                        sittingScreen model sitting

                    _ ->
                        todayScreen model
                , captureBar model
                ]

            Decide ->
                [ decideScreen model ]

            Tray ->
                [ trayScreen model ]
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
        [ standing model.justCleared state
        , errorView model
        , case state.sitting of
            Just sitting ->
                runningRow sitting

            Nothing ->
                suggestionsView state.checkedIn state.suggestions
        , Ui.maybeView state.horizon horizonSchedule
        , let
            rows =
                List.map entryRow state.forToday ++ List.map stalledRow state.stalled
          in
          part "For today" "dg-day-for" rows (ul [ class "dg-day-rows" ] rows)
        , if state.horizon == Nothing then
            part "Fixed today" "dg-day-fixed" state.fixed (ul [ class "dg-day-rows" ] (List.map fixedRow state.fixed))

          else
            text ""
        , if state.calendarProblem == "" then
            text ""

          else
            p [ class "dg-day-problem" ] [ text ("Google Calendar: " ++ state.calendarProblem) ]
        , part "What I can do here" "dg-day-here" state.contexts (div [ class "dg-day-places" ] (List.map placeButton state.contexts))
        , if state.review.total == 0 then
            text ""

          else
            thisWeek state
        , section [ class "dg-day-guide", attribute "aria-labelledby" "dg-day-guide" ]
            (h3 [ id "dg-day-guide", class "dg-day-heading" ] [ text "Other views" ] :: List.map guideGroup state.guide)
        ]


{-| All that Dragonglass can see is settled.
-}
isSettled : State -> Bool
isSettled state =
    state.read && List.isEmpty state.decisions && state.putOff == 0 && state.review.due == 0


isAllClear : State -> Bool
isAllClear state =
    isSettled state && state.physicalInbox == Emptied


standing : Bool -> State -> Html Msg
standing justCleared state =
    let
        count =
            List.length state.decisions

        briefing =
            state.horizon /= Nothing && count > 0 && state.read

        settled =
            isSettled state

        allClear =
            isAllClear state

        projectsDue =
            Ui.plural state.review.due "Project"
                ++ (if state.review.due == 1 then
                        " is"

                    else
                        " are"
                   )
                ++ " due for a look."

        putOff =
            if state.putOff == 1 then
                "One thing you put off asks again tomorrow."

            else
                String.fromInt state.putOff ++ " things you put off ask again tomorrow."

        ( headline, line ) =
            if not state.read then
                ( "Today", "Reading your notes…" )

            else if count > 0 then
                ( if count == 1 then
                    "One thing to decide"

                  else
                    String.fromInt count ++ " things to decide"
                , "About "
                    ++ Ui.plural state.minutes "minute"
                    ++ ". "
                    ++ (if state.review.due > 0 then
                            projectsDue

                        else
                            "Everything else has its place."
                       )
                )

            else if state.review.due > 0 then
                ( "Nothing to decide"
                , projectsDue
                    ++ (if state.review.due > 3 then
                            " A few at a time is fine."

                        else
                            ""
                       )
                )

            else if state.putOff > 0 then
                ( "Enough decided for now", putOff )

            else
                case state.physicalInbox of
                    Unasked ->
                        ( "Is your physical inbox empty?", "Everything in Dragonglass is decided and has its place." )

                    LeftForTomorrow ->
                        ( "Clear, except your physical inbox", "Today asks about it again tomorrow." )

                    Emptied ->
                        ( "All clear", "Every open thing is decided and has its place." )
    in
    section [ classList [ ( "dg-day-standing", True ), ( "is-clear", count == 0 ), ( "has-picture", allClear ), ( "is-just-cleared", justCleared ) ] ]
        [ if allClear then
            div [ class "dg-day-picture", attribute "aria-hidden" "true" ] []

          else
            mist state
        , h2 [ id "dg-day-headline", attribute "tabindex" "-1" ]
            [ text
                (if briefing then
                    "Today"

                 else
                    headline
                )
            ]
        , p []
            [ text
                (if briefing then
                    headline ++ " · " ++ line

                 else
                    line
                )
            ]
        , if briefing then
            horizonCounts state.decisions

          else
            text ""
        , if count > 0 then
            mainStep state (Show Decide) "Decide now"

          else if reviewLeads state then
            mainStep state (Send (Command.OpenView "review")) "Look at Projects"

          else if settled && state.physicalInbox == Unasked then
            div [ class "dg-day-tray", attribute "role" "group", attribute "aria-labelledby" "dg-day-headline" ]
                [ mainStep state (AnswerTray True) "Yes, it’s empty"
                , button [ class "dg-day-decide", onClick (Show Tray) ] [ text "Go through it" ]
                , button [ class "dg-flat-button dg-decide-later", onClick (AnswerTray False) ] [ text "Not today" ]
                ]

          else if settled && state.physicalInbox == LeftForTomorrow then
            button [ class "dg-day-decide", onClick (Show Tray) ] [ text "Go through it now" ]

          else
            text ""
        ]


{-| The picture of "All clear" while something is still open: under mist that thins with every answer, so there is
something to look forward to. Even the last open thing leaves some, so that only "All clear" shows it whole.
-}
mist : State -> Html Msg
mist state =
    let
        open =
            toFloat (List.length state.decisions + state.putOff + state.review.due)

        thickness =
            if state.read then
                0.3 + 0.7 * open / (open + 3)

            else
                1
    in
    div [ class "dg-day-mist", attribute "style" ("--dg-mist: " ++ String.fromFloat thickness), attribute "aria-hidden" "true" ] []


{-| Whether the way to the Project Review stands under the headline, and so not again further down.
-}
reviewLeads : State -> Bool
reviewLeads state =
    state.read && List.isEmpty state.decisions && state.review.due > 0


{-| One main button at a time: with a Sitting to start, that is it. Plain until that is known, so it doesn't change colour.
-}
mainStep : State -> Msg -> String -> Html Msg
mainStep state msg label =
    button [ classList [ ( "dg-day-decide", True ), ( "mod-cta", state.sitting == Nothing && (Maybe.map (.sitting >> (==) Nothing) state.suggestions |> Maybe.withDefault False) ) ], onClick msg ]
        [ text label ]


part : String -> String -> List a -> Html Msg -> Html Msg
part title name entries content =
    if List.isEmpty entries then
        text ""

    else
        section [ attribute "aria-labelledby" name ] [ h3 [ id name, class "dg-day-heading" ] [ text title ], content ]


entryRow : Entry -> Html Msg
entryRow entry =
    li [ class "dg-day-row" ]
        [ tick entry.id entry.title
        , button [ class "dg-flat-button dg-day-main", onClick (Send (Command.EditAction entry.id)) ]
            [ titleLine entry.focus entry.title, aboutLine entry.detail, Ui.picture "dg-day-thumb" entry.imageUrl ]
        ]


stalledRow : Stalled -> Html Msg
stalledRow entry =
    li [ class "dg-day-row is-stalled" ]
        (if entry.actionId == "" then
            [ div [ class "dg-day-main" ] [ titleLine False entry.title, aboutLine entry.detail ]
            , button [ onClick (Send (Command.NewActionModal entry.projectId)) ] [ text "Add a step" ]
            ]

         else
            [ button [ class "dg-flat-button dg-day-main", onClick (Send (Command.EditAction entry.actionId)) ]
                [ titleLine False entry.title, aboutLine entry.detail ]
            ]
        )


{-| A title, with the star of an Action in focus before it.
-}
titleLine : Bool -> String -> Html Msg
titleLine focused title =
    span [ class "dg-day-title" ]
        [ if focused then
            Ui.star

          else
            text ""
        , text title
        ]


tick : String -> String -> Html Msg
tick actionId title =
    button [ class "dg-flat-button dg-day-tick", onClick (Send (Command.Finish actionId)) ]
        [ span [ class "dg-day-box", attribute "aria-hidden" "true" ] [], Ui.srOnly ("Mark “" ++ title ++ "” done") ]


aboutLine : String -> Html Msg
aboutLine line =
    if line == "" then
        text ""

    else
        span [ class "dg-day-about" ] (Ui.starred line)


horizonCounts : List Decision -> Html Msg
horizonCounts pending =
    let
        count kind name destination =
            let
                n =
                    List.length (List.filter (\item -> item.kind == kind) pending)
            in
            if n == 0 then
                text ""

            else
                button [ class "dg-flat-button", onClick (Send (Command.OpenView destination)) ]
                    [ strong [] [ text (String.padLeft 2 '0' (String.fromInt n)) ], text (" " ++ name) ]
    in
    div [ class "dg-horizon-counts" ]
        [ count "inbox" "Inbox" "inbox"
        , count "follow-up" "Follow-ups" "board"
        , count "passed" "Past due" "board"
        , count "stuck" "Projects" "projects"
        ]


horizonSchedule : List Slot -> Html Msg
horizonSchedule slots =
    let
        slot entry =
            li
                [ classList [ ( "is-free", entry.free ) ]
                , attribute "style" ("flex-grow:" ++ String.fromInt entry.minutes)
                ]
                [ span [] [ text entry.time ]
                , if entry.free then
                    button [ class "dg-flat-button", onClick (Send (Command.OpenView "next")) ]
                        [ text (entry.title ++ " ›") ]

                  else
                    strong [] [ text entry.title ]
                ]
    in
    part "Fixed today" "dg-day-fixed" slots (ul [ class "dg-horizon-track" ] (List.map slot slots))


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


{-| Something to sit down to, which starts from here, and something easy for a few minutes: an
Action, a piece of upkeep when none is open, or every few days a spot to clean. A tap on an Action, beside its button or box, opens "What to do next?" on it.
Beside the heading is the check-in they go by, so that the Sitting stays on top.
-}
suggestionsView : String -> Maybe Suggestions -> Html Msg
suggestionsView checkedIn gathered =
    section [ attribute "aria-labelledby" "dg-day-now" ]
        (div [ class "dg-day-now-head" ]
            [ h3 [ id "dg-day-now", class "dg-day-heading" ] [ text "What to do next?" ]
            , if checkedIn == "" then
                text ""

              else
                span [ class "dg-day-about" ] [ text ("Last at " ++ checkedIn) ]
            , button [ onClick (Send Command.CheckIn) ] [ text "Check in" ]
            ]
            :: (case gathered of
                    Nothing ->
                        [ suggestionRow "" "" False "Looking for something that fits…" "" "" ]

                    Just suggestions ->
                        case ( suggestions.sitting, suggestions.other, [ Maybe.map upkeepRow suggestions.upkeep, Maybe.map cleanupRow suggestions.cleanup ] |> List.filterMap identity ) of
                            ( Nothing, Nothing, [] ) ->
                                [ suggestionRow "" "" False "Nothing to suggest right now" "Say how you are, and look again" "" ]

                            ( sitting, other, standIn ) ->
                                let
                                    second kind row =
                                        div []
                                            [ if sitting == Nothing then
                                                text ""

                                              else
                                                p [ class "dg-day-question" ] [ text (otherwise suggestions.easyFits kind) ]
                                            , row
                                            ]
                                in
                                [ Ui.maybeView suggestions.poorNight
                                    (\score -> p [ class "dg-day-question" ] [ text ("Lighter things first: your sleep score is " ++ String.fromInt score ++ ".") ])
                                , Ui.maybeView sitting
                                    (\entry ->
                                        div [ class "dg-day-sitting-card" ]
                                            [ button [ class "dg-flat-button dg-day-main", onClick (Send (Command.OpenSuggestion entry.id)) ]
                                                [ span [ class "dg-day-about" ] [ text "Sitting" ]
                                                , strong [ class "dg-day-sitting-title" ] [ titleLine entry.focus entry.title ]
                                                , aboutLine entry.detail
                                                ]
                                            , button [ class "mod-cta dg-day-start", onClick (StartSitting { actionId = entry.actionId, minutes = entry.minutes }) ]
                                                [ text ("Start " ++ Ui.plural entry.minutes "minute") ]
                                            , Ui.picture "dg-day-cover" entry.imageUrl
                                            ]
                                    )
                                , Ui.maybeView other
                                    (\entry ->
                                        second entry.kind
                                            (suggestionRow entry.id entry.actionId entry.focus entry.title entry.detail entry.imageUrl)
                                    )
                                , div [] (List.map (second "easy") standIn)
                                ]
               )
        )


upkeepRow : { step : String, title : String, detail : String } -> Html Msg
upkeepRow entry =
    div [ class "dg-day-row" ]
        [ button
            [ class "dg-flat-button dg-day-link"
            , onClick
                (if entry.step == "decide" then
                    Show Decide

                 else
                    Send Command.OpenUpkeep
                )
            ]
            [ titleLine False entry.title, aboutLine entry.detail, arrow ]
        ]


{-| Nothing opens from here: it is done away from the screen.
-}
cleanupRow : Cleanup -> Html Msg
cleanupRow { spot, detail } =
    let
        answer name =
            onClick (Send (Command.AnswerCleanup { spot = spot, answer = name }))
    in
    div [ class "dg-day-cleanup" ]
        [ div [ class "dg-day-row" ]
            [ button [ class "dg-flat-button dg-day-tick", answer "cleaned" ]
                [ span [ class "dg-day-box", attribute "aria-hidden" "true" ] [], Ui.srOnly ("Mark “" ++ spot ++ "” done") ]
            , div [ class "dg-day-spot" ] [ span [ class "dg-day-title" ] [ text spot ], aboutLine detail ]
            ]
        , div [ class "dg-day-steps" ]
            [ button [ class "dg-flat-button", answer "fine" ] [ text "Already fine" ]
            , button [ class "dg-flat-button", answer "not-today" ] [ text "Not today" ]
            ]
        ]


otherwise : Bool -> String -> String
otherwise easyFits kind =
    case kind of
        "started" ->
            "Or go on with"

        "break" ->
            "Or take a break"

        "easy" ->
            if easyFits then
                "Or something easy, which fits your check-in"

            else
                "Or something easy"

        _ ->
            "Or something else"


suggestionRow : String -> String -> Bool -> String -> String -> String -> Html Msg
suggestionRow suggestionId actionId focused title detail imageUrl =
    div [ class "dg-day-row" ]
        [ if actionId == "" then
            text ""

          else
            tick actionId title
        , button [ class "dg-flat-button dg-day-link", onClick (Send (Command.OpenSuggestion suggestionId)) ]
            [ titleLine focused title, aboutLine detail, Ui.picture "dg-day-thumb" imageUrl, arrow ]
        ]


remaining : Int -> Sitting -> Int
remaining nowMs sitting =
    let
        stretch =
            case sitting.resumedAtMs of
                Just resumedAt ->
                    toFloat (max 0 (nowMs - resumedAt)) / 1000

                Nothing ->
                    0
    in
    max 0 (sitting.plannedMinutes * 60 - floor (sitting.focusedBefore + stretch))


{-| The running Sitting instead of everything else on Today, then whether its Action is done.
-}
sittingScreen : Model -> Sitting -> Html Msg
sittingScreen model sitting =
    let
        left =
            remaining model.nowMs sitting

        paused =
            sitting.resumedAtMs == Nothing

        over =
            left == 0 || (model.stopping && paused)

        openSitting =
            Send (Command.OpenView "sitting")
    in
    div [ class "dg-day-page dg-day-focus" ]
        [ if sitting.project == "" then
            text ""

          else
            p [ class "dg-day-about" ] [ text sitting.project ]
        , h2 [ id "dg-day-sitting", attribute "tabindex" "-1" ] [ text sitting.title ]
        , errorView model
        , if over then
            if sitting.onAction then
                div [ class "dg-day-over" ]
                    [ p [ class "dg-decide-ask", id "dg-day-over" ] [ text "Is it done?" ]
                    , div [ class "dg-day-pair", attribute "role" "group", attribute "aria-labelledby" "dg-day-over" ]
                        [ button [ onClick (FinishSitting True) ] [ text "✓ Done" ]
                        , button [ onClick (FinishSitting False) ] [ text "Not yet" ]
                        ]
                    , p [ class "dg-day-about" ] [ text "“Not yet” leaves it open for another time." ]
                    , if left > 0 then
                        button [ class "dg-flat-button dg-decide-later", onClick KeepGoing ] [ text "Keep going" ]

                      else
                        text ""
                    ]

            else
                div [ class "dg-day-over" ]
                    [ p [ class "dg-decide-ask" ] [ text "The time is up." ]
                    , button [ class "mod-cta dg-day-start", onClick openSitting ] [ text "Finish the Sitting" ]
                    ]

          else
            div [ class "dg-day-running" ]
                [ div [ classList [ ( "dg-day-clock", True ), ( "is-paused", paused ) ], attribute "role" "timer", attribute "aria-live" "off" ]
                    [ text (Ui.timer left) ]
                , p [ class "dg-day-about" ]
                    [ text
                        (if paused then
                            "Paused"

                         else
                            "Until " ++ sitting.until
                        )
                    ]
                , if sitting.onAction then
                    button [ class "mod-cta dg-day-start", onClick (FinishSitting True) ] [ text "✓ Done" ]

                  else
                    text ""
                , div [ class "dg-day-pair" ]
                    [ if paused then
                        button [ onClick (Send Command.ResumeSitting) ] [ text "Resume" ]

                      else
                        button [ onClick (Send Command.PauseSitting) ] [ text "Pause" ]
                    , if paused && sitting.onAction then
                        button [ onClick StopSitting ] [ text "Stop here" ]

                      else
                        button [ onClick openSitting ] [ text "Notes and files" ]
                    ]
                ]
        , button [ class "dg-flat-button dg-decide-later", onClick (SetAside True) ] [ text "Show the rest of Today" ]
        ]


{-| The way back to the running Sitting, while the rest of Today is shown.
-}
runningRow : Sitting -> Html Msg
runningRow sitting =
    section [ attribute "aria-labelledby" "dg-day-now" ]
        [ h3 [ id "dg-day-now", class "dg-day-heading" ] [ text "Your Sitting" ]
        , button [ class "dg-flat-button dg-day-link", onClick (SetAside False) ]
            [ span [ class "dg-day-title" ] [ text sitting.title ]
            , aboutLine
                (if sitting.resumedAtMs == Nothing then
                    "Paused"

                 else if sitting.until == "" then
                    ""

                 else
                    "Until " ++ sitting.until
                )
            , arrow
            ]
        ]


thisWeek : State -> Html Msg
thisWeek state =
    section [ attribute "aria-labelledby" "dg-day-review" ]
        [ h3 [ id "dg-day-review", class "dg-day-heading" ] [ text "This week" ]
        , if reviewLeads state then
            text ""

          else
            button [ class "dg-flat-button dg-day-link", onClick (Send (Command.OpenView "review")) ]
                [ span [ class "dg-day-title" ] [ text "Project Review" ]
                , aboutLine
                    (if state.review.done >= state.review.total then
                        "Nothing is due"

                     else
                        String.fromInt state.review.done ++ " of " ++ Ui.plural state.review.total "Project" ++ " up to date"
                    )
                , arrow
                ]
        , button [ class "dg-flat-button dg-day-link", onClick (Send Command.OpenOverview) ]
            [ span [ class "dg-day-title" ] [ text "Overview" ]
            , aboutLine
                (if state.overview.daysAgo < 0 then
                    "All your Projects on one page, once a week"

                 else if state.overview.daysAgo == 0 then
                    "You saw all your Projects today"

                 else
                    (if state.overview.due then
                        "You last saw all your Projects "

                     else
                        "You saw all your Projects "
                    )
                        ++ Ui.plural state.overview.daysAgo "day"
                        ++ " ago"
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
    let
        optional name words =
            if words == "" then
                text ""

            else
                p [ class name ] [ text words ]
    in
    div [ class "dg-decide-question" ]
        [ div [ class "dg-decide-card" ]
            [ p [ class "dg-decide-source" ] [ text decision.source ]
            , h2 [ id "dg-decide-title", attribute "tabindex" "-1" ] [ text decision.title ]
            , if model.state.picture.url == "" then
                text ""

              else
                button [ class "dg-flat-button dg-decide-picture", onClick (Send (Command.OpenFile model.state.picture.path)) ]
                    [ img [ Html.Attributes.src model.state.picture.url, Html.Attributes.alt "" ] [], Ui.srOnly "Open the picture" ]
            , if model.state.picture.itemId == "" then
                text ""

              else
                photoText model model.state.picture
            , optional "dg-decide-from" model.state.note.from
            , optional "dg-decide-note" model.state.note.text
            , if model.state.mailItemId /= "" then
                button [ class "dg-flat-button dg-decide-mail", onClick (Send (Command.OpenMail model.state.mailItemId)) ] [ text "✉ Open in Mail" ]

              else
                text ""
            ]
        , errorView model
        , case model.wording of
            Just wording ->
                wordsView model decision wording

            Nothing ->
                choices decision
        ]


photoText : Model -> Picture -> Html Msg
photoText model picture =
    PhotoText.view
        { name = "decide", readable = picture.readable, read = ReadPhotoText picture.itemId, edit = PhotoTextChanged picture.itemId }
        (case Dict.get picture.itemId model.photoTexts of
            Just reading ->
                Just reading

            Nothing ->
                PhotoText.known picture.text
        )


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


{-| The physical inbox is only sorted here, never decided on: what needs thinking about is photographed with the phone's
own camera, all of it in one go, and the photos are added together. Nothing else has to be typed or ticked off.
-}
trayScreen : Model -> Html Msg
trayScreen model =
    div [ class "dg-decide" ]
        [ header [ class "dg-decide-bar" ]
            [ button [ class "dg-flat-button dg-icon-button", onClick (Show Today) ] (Ui.iconLabel "←" "Back to Today") ]
        , div [ class "dg-decide-body" ]
            [ div [ class "dg-decide-question" ]
                [ div [ class "dg-decide-card" ]
                    [ p [ class "dg-decide-source" ] [ text "Physical inbox" ]
                    , h2 [ id "dg-decide-title", attribute "tabindex" "-1" ] [ text "Does it need thinking about?" ]
                    , p [ class "dg-decide-note" ] [ strong [] [ text "No: " ], text "throw it away, file it, or do it now." ]
                    , p [ class "dg-decide-note" ] [ strong [] [ text "Yes: " ], text "take a photo with your phone’s camera, and go on to the next item." ]
                    , p [ class "dg-decide-note" ] [ text "At the end of the pile, add all the photos at once. You decide on them later." ]
                    , p [ class "dg-tray-noted", attribute "role" "status" ] [ text (trayNews model) ]
                    ]
                , errorView model
                , div [ class "dg-decide-answers" ]
                    [ button [ class "dg-day-start", onClick AddPhotos, disabled (model.state.savingPhotos > 0) ] [ text "Add photos" ]
                    , Html.label [ class "dg-decide-ask", Html.Attributes.for "dg-tray-words" ] [ text "Or say what it is" ]
                    , div [ class "dg-decide-elsewhere" ]
                        [ input
                            [ id "dg-tray-words"
                            , type_ "text"
                            , placeholder "Broken lamp"
                            , value model.inHand
                            , onInput SetInHand
                            , Ui.onEnter { enter = Note, ignore = NoOp }
                            ]
                            []
                        , button [ onClick Note, disabled (String.isEmpty (String.trim model.inHand)) ] [ text "To the Inbox" ]
                        ]
                    , button [ class "mod-cta dg-day-start", onClick (AnswerTray True) ] [ text "It’s empty now" ]
                    , button [ class "dg-flat-button dg-decide-later", onClick (AnswerTray False) ] [ text "Leave the rest for tomorrow" ]
                    ]
                ]
            ]
        ]


trayNews : Model -> String
trayNews model =
    if model.state.savingPhotos > 0 then
        "Adding " ++ Ui.plural model.state.savingPhotos "photo" ++ "…"

    else if model.photos == 0 && List.isEmpty model.noted then
        ""

    else
        "Now in your Inbox: "
            ++ String.join ", "
                ((if model.photos == 0 then
                    []

                  else
                    [ Ui.plural model.photos "photo" ]
                 )
                    ++ model.noted
                )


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
        |> with "read" Decode.bool
        |> with "physicalInbox" physicalInboxDecoder
        |> with "decisions" (Decode.list decisionDecoder)
        |> with "minutes" Decode.int
        |> with "putOff" Decode.int
        |> with "note" (Decode.map2 (\from words -> { from = from, text = words }) (Decode.field "from" Decode.string) (Decode.field "text" Decode.string))
        |> with "mailItemId" Decode.string
        |> with "picture" (Decode.map5 Picture (Decode.field "url" Decode.string) (Decode.field "path" Decode.string) (Decode.field "itemId" Decode.string) (Decode.field "readable" Decode.bool) (Decode.field "text" Decode.string))
        |> with "savingPhotos" Decode.int
        |> with "log" (pair "title" "result" Decode.string)
        |> with "canUndo" Decode.bool
        |> with "forToday" (Decode.list (Decode.map5 Entry (Decode.field "id" Decode.string) (Decode.field "title" Decode.string) (Decode.field "focus" Decode.bool) (Decode.field "detail" Decode.string) (Decode.field "imageUrl" Decode.string)))
        |> with "stalled" (Decode.list (Decode.map4 Stalled (Decode.field "projectId" Decode.string) (Decode.field "actionId" Decode.string) (Decode.field "title" Decode.string) (Decode.field "detail" Decode.string)))
        |> with "horizon" (Decode.nullable (Decode.list (Decode.map4 Slot (Decode.field "time" Decode.string) (Decode.field "title" Decode.string) (Decode.field "minutes" Decode.int) (Decode.field "free" Decode.bool))))
        |> with "fixed" (Decode.list (Decode.map3 Fixed (Decode.field "time" Decode.string) (Decode.field "title" Decode.string) (Decode.field "when" Decode.string)))
        |> Decode.map2 (|>) suggestionsDecoder
        |> with "checkedIn" Decode.string
        |> with "sitting" (Decode.nullable sittingDecoder)
        |> with "calendarProblem" Decode.string
        |> with "contexts" (pair "name" "count" Decode.int)
        |> with "review" (Decode.map3 (\due done total -> { due = due, done = done, total = total }) (Decode.field "due" Decode.int) (Decode.field "done" Decode.int) (Decode.field "total" Decode.int))
        |> with "overview" (Decode.map2 (\due daysAgo -> { due = due, daysAgo = daysAgo }) (Decode.field "due" Decode.bool) (Decode.field "daysAgo" Decode.int))
        |> with "guide" (pair "question" "views" (Decode.list viewDecoder))


physicalInboxDecoder : Decoder PhysicalInbox
physicalInboxDecoder =
    Decode.string
        |> Decode.andThen
            (\state ->
                case state of
                    "ask" ->
                        Decode.succeed Unasked

                    "empty" ->
                        Decode.succeed Emptied

                    "later" ->
                        Decode.succeed LeftForTomorrow

                    _ ->
                        Decode.fail ("Unknown state of the physical inbox: " ++ state)
            )


suggestionsDecoder : Decoder (Maybe Suggestions)
suggestionsDecoder =
    let
        entry build name decoder =
            Decode.map7 build
                (Decode.field "id" Decode.string)
                (Decode.field "actionId" Decode.string)
                (Decode.field "title" Decode.string)
                (Decode.field "focus" Decode.bool)
                (Decode.field "detail" Decode.string)
                (Decode.field "imageUrl" Decode.string)
                (Decode.field name decoder)
    in
    Decode.maybe (Decode.field "suggestions" Decode.value)
        |> Decode.andThen
            (\sent ->
                if sent == Nothing then
                    Decode.succeed Nothing

                else
                    Decode.map6 (\sitting other upkeep cleanup easyFits poorNight -> Just { sitting = sitting, other = other, upkeep = upkeep, cleanup = cleanup, easyFits = easyFits, poorNight = poorNight })
                        (Decode.at [ "suggestions", "sitting" ]
                            (Decode.nullable (entry (\id_ actionId title focused detail imageUrl minutes -> { id = id_, actionId = actionId, title = title, focus = focused, detail = detail, imageUrl = imageUrl, minutes = minutes }) "minutes" Decode.int))
                        )
                        (Decode.at [ "suggestions", "other" ]
                            (Decode.nullable (entry (\id_ actionId title focused detail imageUrl kind -> { id = id_, actionId = actionId, title = title, focus = focused, detail = detail, imageUrl = imageUrl, kind = kind }) "kind" Decode.string))
                        )
                        (Decode.at [ "suggestions", "upkeep" ]
                            (Decode.nullable
                                (Decode.map3 (\step title detail -> { step = step, title = title, detail = detail })
                                    (Decode.field "step" Decode.string)
                                    (Decode.field "title" Decode.string)
                                    (Decode.field "detail" Decode.string)
                                )
                            )
                        )
                        (Decode.at [ "suggestions", "cleanup" ]
                            (Decode.nullable
                                (Decode.map2 Cleanup
                                    (Decode.field "spot" Decode.string)
                                    (Decode.field "detail" Decode.string)
                                )
                            )
                        )
                        (Decode.at [ "suggestions", "easyFits" ] Decode.bool)
                        (Decode.at [ "suggestions", "poorNight" ] (Decode.nullable Decode.int))
            )


sittingDecoder : Decoder Sitting
sittingDecoder =
    Decode.map8 Sitting
        (Decode.field "title" Decode.string)
        (Decode.field "project" Decode.string)
        (Decode.field "onAction" Decode.bool)
        (Decode.field "plannedMinutes" Decode.int)
        (Decode.field "focusedBefore" Decode.float)
        (Decode.field "resumedAtMs" (Decode.nullable Decode.int))
        (Decode.field "nowMs" Decode.int)
        (Decode.field "until" Decode.string)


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
