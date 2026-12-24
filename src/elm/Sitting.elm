port module Sitting exposing (main)

{-| A focused time slice on one Project or one checklist run. Before it starts:
pick the Project and see its Next Actions, or pick a checklist, and set an
intention. While it runs: the intention, the time left, and the Actions or
checklist items to tick off. After it ends: a short wrap-up, filed in the history
below.

The session itself is kept by the host, so it survives closing this view. This
view only counts down from the start and pause times the host reports.

-}

import Browser
import Browser.Dom
import Dict
import Gtd.ActionCard as ActionCard
import Gtd.ActionStatus as ActionStatus
import Gtd.Checklist as Checklist
import Gtd.Command.Sitting as Command exposing (Command)
import Gtd.Data as Data exposing (Action, Project, Snapshot)
import Gtd.Hierarchy as Hierarchy
import Gtd.Id exposing (ActionId, ProjectId)
import Gtd.Mode as Mode
import Gtd.SittingOutcome as Outcome exposing (SittingOutcome)
import Gtd.ProjectStatus as ProjectStatus
import Gtd.Support as Support
import Gtd.Ui as Ui
import Kit.Date as Date
import Kit.Host as Host exposing (Requests)
import Kit.Picker as Picker exposing (Picker)
import Kit.Ui as Ui
import Html exposing (Html, article, button, div, h2, h3, header, input, label, p, section, span, strong, text, textarea)
import Html.Attributes exposing (attribute, checked, class, classList, disabled, for, id, placeholder, rows, style, tabindex, title, type_, value)
import Html.Events exposing (onBlur, onClick, onInput)
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Process
import Set exposing (Set)
import Task
import Time


port sittingToHost : Encode.Value -> Cmd msg


port sittingFromHost : (Decode.Value -> msg) -> Sub msg



-- STATE FROM THE HOST


type alias Active =
    { id : String
    , projectId : ProjectId
    , projectTitle : String
    , checklist : Maybe { runId : String, path : String }

    -- Spent on the Actions in focus, which can belong to any Project.
    , inFocus : Bool
    , intention : String

    -- Thoughts written down while it runs, offered as the reflection at the end.
    , notes : String
    , focusActionIds : List ActionId
    , completedActionIds : List ActionId
    , plannedMinutes : Int
    , focusedBefore : Float
    , resumedAtMs : Maybe Int
    , startedTime : String

    -- The Project's cover image, faint behind the running screen; empty without one.
    , imageUrl : String
    }


type alias Session =
    { id : String
    , projectId : ProjectId
    , projectTitle : String
    , projectPath : String
    , checklistPath : Maybe String
    , inFocus : Bool
    , intention : String
    , day : String
    , startedTime : String
    , endedTime : String
    , focusedMinutes : Int
    , stoppedEarly : Bool
    , outcome : Maybe SittingOutcome
    , reflection : String
    , completedActions : Int

    -- Logged afterwards rather than timed.
    , manual : Bool
    }


type alias SittingState =
    { focusMinutes : Int
    , active : Maybe Active
    , sessions : List Session
    , today : String
    , weekStart : String
    , checklists : List ChecklistChoice
    , checklistRun : Maybe Checklist.Run

    -- The Focus Reset checklist's path, offered on the start screen.
    , focusReset : Maybe String
    , sound : String
    , soundFolder : String
    }


type alias ChecklistChoice =
    { path : String, title : String, itemCount : Int }


{-| What a session is spent on. A checklist isn't a Project, so it is a subject of its own;
so are the Actions in focus (`focus: true`), which can belong to any Project.
-}
type Subject
    = OnProject Project
    | OnChecklist ChecklistChoice
    | OnFocus


type SubjectKey
    = ProjectKey ProjectId
    | ChecklistKey String
    | FocusKey


subjectKey : Subject -> SubjectKey
subjectKey subject =
    case subject of
        OnProject project ->
            ProjectKey project.id

        OnChecklist checklist ->
            ChecklistKey checklist.path

        OnFocus ->
            FocusKey



-- MODEL


type Scope
    = AllSessions
    | ThisSubject


{-| A session that happened without the timer, entered afterwards. Only on a Project:
a checklist session belongs to a run, which a logged one doesn't have.
-}
type alias LogForm =
    { project : Picker Project
    , day : String
    , time : String
    , minutes : String
    , intention : String
    , outcome : Maybe SittingOutcome
    , reflection : String
    , error : Maybe String
    }


type LogField
    = LogDay
    | LogTime
    | LogMinutes
    | LogIntention
    | LogReflection


type alias Model =
    { snapshot : Snapshot
    , state : SittingState
    , nowMs : Int
    , subject : Picker Subject

    -- A checklist chosen before the host has listed the checklists.
    , pendingChecklist : Maybe String
    , focusIds : Set ActionId

    -- Narrows the start screen's cards to one context and one mode; `Nothing` shows them all.
    , contextFilter : Maybe String
    , modeFilter : Maybe String
    , intention : String
    , minutes : String
    , wrappingUp : Bool
    , outcome : Maybe SittingOutcome

    -- The running session's notes, which become its reflection: one text from start to end.
    , reflection : String

    -- The notes as the host last had them, to tell unsaved typing from a change elsewhere.
    , notesSynced : String

    -- Counts edits, so only the last one of a burst is saved.
    , notesEdits : Int
    , scope : Scope
    , historyLimit : Int
    , logForm : Maybe LogForm

    -- The running session's Support Material, per Project of its tree, and what is unfolded.
    , sessionSupport : List Support.Material
    , support : Dict.Dict ProjectId Support.State
    , supportOpen : Set ProjectId

    -- The working time balance from mite, as the host reads it.
    , workBalance : WorkBalance
    , requests : Requests Pending
    , error : Maybe String

    -- The tab was closed: timers off (see `Host.isClosing`).
    , closed : Bool
    }


type Msg
    = GotHost Decode.Value
    | Tick Time.Posix
    | SubjectPicker (Picker.PickerMsg Subject)
    | ChooseFocusReset String
    | ToggleFocus ActionId Bool
    | SetContextFilter String
    | SetModeFilter String
    | IntentionChanged String
    | MinutesChanged String
    | Start
    | Pause
    | Resume
    | FinishEarly
    | KeepGoing
    | ChooseOutcome SittingOutcome
    | ReflectionChanged String
    | SaveNotes Int
    | Finish
    | Discard
    | CompleteAction ActionId
    | SetScope Scope
    | ShowMore
    | OpenLog
    | CloseLog
    | LogPicker (Picker.PickerMsg Project)
    | LogChanged LogField String
    | LogOutcome SittingOutcome
    | SaveLog
    | ToggleSupportBlock ProjectId
    | SupportMsg ProjectId Support.Msg
    | Send Command
    | NoOp


{-| The working time balance: minutes logged in mite since a start day against the hours owed,
counted through yesterday, with today apart. The host works it out (`src/domain/work-balance.ts`).
-}
type WorkBalance
    = BalanceOff
    | BalanceLoading
    | BalanceFailed String
    | BalanceReady ReadyBalance


type alias ReadyBalance =
    { balanceMinutes : Int
    , through : Maybe String
    , start : String
    , todayWorkedMinutes : Int
    , todayTargetMinutes : Int

    -- Why nothing is owed today: a holiday, a day off, not a workday.
    , todayOff : Maybe String
    , unsent : Int
    , checkedTime : String
    , refreshing : Bool
    }


{-| What a host reply should finish.
-}
type Pending
    = IgnoreReply
    | ReadSupport ProjectId String
    | OpenNewSupportNote ProjectId
    | LoggedPast


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , subscriptions = subscriptions
        , view = view
        }


type alias Flags =
    { snapshot : Snapshot, state : SittingState, initialProjectId : Maybe ProjectId, initialChecklistPath : Maybe String, nowMs : Int }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    case Decode.decodeValue flagsDecoder flags of
        Ok decoded ->
            ( initialModel decoded.snapshot decoded.state decoded.nowMs
                |> selectProject decoded.initialProjectId
                |> selectChecklist decoded.initialChecklistPath
            , Cmd.none
            )

        Err error ->
            let
                blank =
                    initialModel Data.empty emptyState 0
            in
            ( { blank | error = Just (Decode.errorToString error) }, Cmd.none )


initialModel : Snapshot -> SittingState -> Int -> Model
initialModel snapshot state nowMs =
    { snapshot = snapshot
    , state = state
    , nowMs = nowMs
    , subject = Picker.init "" Nothing
    , pendingChecklist = Nothing
    , focusIds = Set.empty
    , contextFilter = Nothing
    , modeFilter = Nothing
    , intention = ""
    , minutes = String.fromInt state.focusMinutes
    , wrappingUp = False
    , outcome = Nothing
    , reflection = state.active |> Maybe.map .notes |> Maybe.withDefault ""
    , notesSynced = state.active |> Maybe.map .notes |> Maybe.withDefault ""
    , notesEdits = 0
    , scope = AllSessions
    , historyLimit = 20
    , logForm = Nothing
    , sessionSupport = []
    , support = Dict.empty
    , supportOpen = Set.empty
    , workBalance = BalanceOff
    , requests = Host.noRequests
    , error = Nothing
    , closed = False
    }


emptyState : SittingState
emptyState =
    { focusMinutes = 25, active = Nothing, sessions = [], today = "", weekStart = "", checklists = [], checklistRun = Nothing, focusReset = Nothing, sound = "off", soundFolder = "" }


selectProject : Maybe ProjectId -> Model -> Model
selectProject maybeId model =
    case maybeId |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects) of
        Just project ->
            { model
                | subject = Picker.init (Hierarchy.breadcrumb model.snapshot.projects project) (Just (OnProject project))
                , focusIds = Set.empty
                , scope = ThisSubject
                , pendingChecklist = Nothing
            }

        Nothing ->
            model


{-| Chooses a checklist, or waits for it until the host has listed the checklists.
-}
selectChecklist : Maybe String -> Model -> Model
selectChecklist maybePath model =
    case maybePath of
        Just path ->
            case List.filter (\checklist -> checklist.path == path) model.state.checklists |> List.head of
                Just checklist ->
                    { model
                        | subject = Picker.init checklist.title (Just (OnChecklist checklist))
                        , focusIds = Set.empty
                        , scope = ThisSubject
                        , pendingChecklist = Nothing
                    }

                Nothing ->
                    { model | pendingChecklist = Just path }

        Nothing ->
            model


subscriptions : Model -> Sub Msg
subscriptions model =
    if model.closed then
        Sub.none

    else
        subscriptionsWhileOpen model


subscriptionsWhileOpen : Model -> Sub Msg
subscriptionsWhileOpen model =
    Sub.batch
        [ sittingFromHost GotHost
        , if model.state.active /= Nothing then
            Time.every 1000 Tick

          else
            Sub.none
        ]



-- UPDATE


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            if Host.isClosing value then
                ( { model | closed = True }, Cmd.none )

            else
                receiveHost value model

        Tick now ->
            ( { model | nowMs = Time.posixToMillis now }, Cmd.none )

        SubjectPicker pickerMsg ->
            let
                picked =
                    Picker.update pickerMsg (subjectSuggestions model) (subjectLabel model) model.subject
            in
            let
                changed =
                    Maybe.map subjectKey (Picker.selection picked) /= Maybe.map subjectKey (Picker.selection model.subject)
            in
            ( { model
                | subject = picked
                , pendingChecklist = Nothing
                , focusIds =
                    if changed then
                        Set.empty

                    else
                        model.focusIds
                , contextFilter =
                    if changed then
                        Nothing

                    else
                        model.contextFilter
                , modeFilter =
                    if changed then
                        Nothing

                    else
                        model.modeFilter
              }
            , Cmd.none
            )

        ChooseFocusReset path ->
            let
                chosen =
                    selectChecklist (Just path) model
            in
            ( { chosen
                | intention =
                    if String.isEmpty (String.trim model.intention) then
                        "Clear my head and know what comes next."

                    else
                        model.intention
              }
            , Cmd.none
            )

        SetContextFilter context ->
            ( { model
                | contextFilter =
                    if String.isEmpty context then
                        Nothing

                    else
                        Just context
              }
            , Cmd.none
            )

        SetModeFilter mode ->
            ( { model
                | modeFilter =
                    if String.isEmpty mode then
                        Nothing

                    else
                        Just mode
              }
            , Cmd.none
            )

        ToggleFocus actionId on ->
            ( { model
                | focusIds =
                    if on then
                        Set.insert actionId model.focusIds

                    else
                        Set.remove actionId model.focusIds
              }
            , Cmd.none
            )

        IntentionChanged intention ->
            ( { model | intention = intention }, Cmd.none )

        MinutesChanged minutes ->
            ( { model | minutes = minutes }, Cmd.none )

        Start ->
            case ( Picker.selection model.subject, plannedMinutes model ) of
                ( Just subject, Just minutes ) ->
                    if String.isEmpty (String.trim model.intention) then
                        ( model, Cmd.none )

                    else
                        send
                            (case subject of
                                OnProject project ->
                                    Command.StartSitting
                                        { projectId = project.id
                                        , intention = String.trim model.intention
                                        , focusActionIds = Set.toList model.focusIds
                                        , minutes = minutes
                                        }

                                OnChecklist checklist ->
                                    Command.StartChecklistSitting
                                        { path = checklist.path
                                        , intention = String.trim model.intention
                                        , minutes = minutes
                                        }

                                OnFocus ->
                                    Command.StartFocusSitting
                                        { intention = String.trim model.intention
                                        , focusActionIds = Set.toList model.focusIds
                                        , minutes = minutes
                                        }
                            )
                            { model | wrappingUp = False, outcome = Nothing, reflection = "" }
                            |> Tuple.mapSecond (\cmd -> Cmd.batch [ cmd, scrollToTop ])

                _ ->
                    ( model, Cmd.none )

        Pause ->
            send Command.PauseSitting model

        Resume ->
            send Command.ResumeSitting model

        FinishEarly ->
            -- Writing the wrap-up is not focus time, so the clock stops while it is open.
            send Command.PauseSitting { model | wrappingUp = True }
                |> Tuple.mapSecond (\cmd -> Cmd.batch [ cmd, scrollToTop ])

        KeepGoing ->
            send Command.ResumeSitting { model | wrappingUp = False }

        ChooseOutcome outcome ->
            ( { model | outcome = Just outcome }, Cmd.none )

        ReflectionChanged reflection ->
            let
                edits =
                    model.notesEdits + 1
            in
            ( { model | reflection = reflection, notesEdits = edits }
              -- Saved once typing pauses, so a burst of keys writes the log once.
            , Process.sleep 1000 |> Task.perform (\_ -> SaveNotes edits)
            )

        SaveNotes edits ->
            if edits == model.notesEdits && model.reflection /= model.notesSynced && model.state.active /= Nothing then
                send (Command.SetSittingNotes model.reflection) model

            else
                ( model, Cmd.none )

        Finish ->
            send (Command.FinishSitting model.outcome (String.trim model.reflection))
                { model | wrappingUp = False, outcome = Nothing, reflection = "", intention = "", focusIds = Set.empty }

        Discard ->
            send Command.DiscardSitting { model | wrappingUp = False, outcome = Nothing, reflection = "" }

        CompleteAction actionId ->
            send (Command.CompleteSittingAction actionId) model

        SetScope scope ->
            ( { model | scope = scope }, Cmd.none )

        ShowMore ->
            ( { model | historyLimit = model.historyLimit + 20 }, Cmd.none )

        OpenLog ->
            let
                -- The Project chosen for the next session is the likeliest one.
                project =
                    case Picker.selection model.subject of
                        Just (OnProject chosen) ->
                            Picker.init (Hierarchy.breadcrumb model.snapshot.projects chosen) (Just chosen)

                        _ ->
                            Picker.init "" Nothing
            in
            ( { model
                | logForm =
                    Just
                        { project = project
                        , day = model.state.today
                        , time = ""
                        , minutes = String.fromInt model.state.focusMinutes
                        , intention = ""
                        , outcome = Nothing
                        , reflection = ""
                        , error = Nothing
                        }
              }
            , Task.attempt (\_ -> NoOp) (Browser.Dom.focus logProjectId)
            )

        CloseLog ->
            ( { model | logForm = Nothing }, Task.attempt (\_ -> NoOp) (Browser.Dom.focus logButtonId) )

        LogPicker pickerMsg ->
            withLogForm model
                (\form ->
                    ( { form | project = Picker.update pickerMsg (projectSuggestions model (Picker.query form.project)) (Hierarchy.breadcrumb model.snapshot.projects) form.project }
                    , Cmd.none
                    )
                )

        LogChanged field input ->
            withLogForm model
                (\form ->
                    ( case field of
                        LogDay ->
                            { form | day = input }

                        LogTime ->
                            { form | time = input }

                        LogMinutes ->
                            { form | minutes = input }

                        LogIntention ->
                            { form | intention = input }

                        LogReflection ->
                            { form | reflection = input }
                    , Cmd.none
                    )
                )

        LogOutcome outcome ->
            withLogForm model (\form -> ( { form | outcome = Just outcome }, Cmd.none ))

        SaveLog ->
            case model.logForm |> Maybe.andThen logCommand of
                Just command ->
                    sendFor LoggedPast command model

                Nothing ->
                    ( model, Cmd.none )

        ToggleSupportBlock projectId ->
            ( { model
                | supportOpen =
                    if Set.member projectId model.supportOpen then
                        Set.remove projectId model.supportOpen

                    else
                        Set.insert projectId model.supportOpen
              }
            , Cmd.none
            )

        SupportMsg projectId supportMsg ->
            let
                ( state, request ) =
                    Support.update supportMsg (supportState projectId model)

                next =
                    { model | support = Dict.insert projectId state model.support }
            in
            case request of
                Just ask ->
                    supportRequest projectId ask next

                Nothing ->
                    ( next, Cmd.none )

        Send command ->
            send command model

        NoOp ->
            ( model, Cmd.none )


send : Command -> Model -> ( Model, Cmd Msg )
send command model =
    sendFor IgnoreReply command model


sendFor : Pending -> Command -> Model -> ( Model, Cmd Msg )
sendFor pending command model =
    let
        ( requestId, requests ) =
            Host.issue pending model.requests
    in
    ( { model | requests = requests, error = Nothing }, sittingToHost (Host.envelope requestId (Command.encode command)) )


withLogForm : Model -> (LogForm -> ( LogForm, Cmd Msg )) -> ( Model, Cmd Msg )
withLogForm model change =
    case model.logForm of
        Just form ->
            let
                ( next, cmd ) =
                    change form
            in
            ( { model | logForm = Just next }, cmd )

        Nothing ->
            ( model, Cmd.none )


{-| What the log form saves, once it has a Project, a day, a start, a length and an
intention. The host checks the rest: over already, overlapping nothing.
-}
logCommand : LogForm -> Maybe Command
logCommand form =
    case ( Picker.selection form.project, validMinutes form.minutes ) of
        ( Just project, Just minutes ) ->
            if String.isEmpty form.day || String.length form.time < 5 || String.isEmpty (String.trim form.intention) then
                Nothing

            else
                Just
                    (Command.LogSitting
                        { projectId = project.id
                        , start = form.day ++ "T" ++ String.left 5 form.time
                        , minutes = minutes
                        , intention = String.trim form.intention
                        , outcome = form.outcome
                        , reflection = String.trim form.reflection
                        }
                    )

        _ ->
            Nothing


plannedMinutes : Model -> Maybe Int
plannedMinutes model =
    validMinutes model.minutes


validMinutes : String -> Maybe Int
validMinutes typed =
    String.toInt (String.trim typed)
        |> Maybe.andThen
            (\minutes ->
                if minutes >= 1 && minutes <= 180 then
                    Just minutes

                else
                    Nothing
            )



-- HOST EVENTS


type HostEvent
    = SnapshotEvent Snapshot
    | StateEvent SittingState
    | SelectProjectEvent ProjectId
    | SelectChecklistEvent String
    | SessionSupportEvent (List Support.Material)
    | WorkBalanceEvent WorkBalance
    | Replied Host.Outcome


supportState : ProjectId -> Model -> Support.State
supportState projectId model =
    Dict.get projectId model.support |> Maybe.withDefault Support.init


{-| What a Project's Support Material asks of the host, as on the Project page.
-}
supportRequest : ProjectId -> Support.Request -> Model -> ( Model, Cmd Msg )
supportRequest projectId request model =
    case request of
        Support.OpenFile path ->
            send (Command.OpenFile path) model

        Support.OpenChat path ->
            send (Command.ShowChat path) model

        Support.OpenUrl url ->
            send (Command.OpenLink url) model

        Support.ReadNote path ->
            sendFor (ReadSupport projectId path) (Command.ReadSupportNote projectId path) model

        Support.SaveNote path body ->
            send (Command.UpdateSupportNote projectId path body) model

        Support.CreateNoteNamed title ->
            sendFor (OpenNewSupportNote projectId) (Command.CreateSupportNote projectId title) model

        Support.CreateGroup ->
            send (Command.CreateSupportGroup projectId) model

        Support.ShowItemMenu itemId x y ->
            send (Command.ShowSupportMenu projectId itemId x y) model

        Support.ShowGroupMenu group x y ->
            send (Command.ShowSupportGroupMenu projectId group x y) model

        Support.MoveItem itemId group beforeId ->
            send (Command.MoveSupportItem projectId itemId group beforeId) model

        Support.MoveGroup group before ->
            send (Command.MoveSupportGroup projectId group before) model

        Support.RememberSort sort ->
            send (Command.SetSupportSort sort) model

        Support.LinkFile ->
            send (Command.LinkProjectFile projectId) model

        Support.AddLinkTo url title ->
            send (Command.AddProjectLink projectId url title) model


finish : Pending -> Decode.Value -> Model -> ( Model, Cmd Msg )
finish pending resultValue model =
    case pending of
        IgnoreReply ->
            ( model, Cmd.none )

        ReadSupport projectId path ->
            case Decode.decodeValue Decode.string resultValue of
                Ok body ->
                    ( { model | support = Dict.insert projectId (Support.gotNoteBody path body (supportState projectId model)) model.support }
                    , Cmd.none
                    )

                Err _ ->
                    ( model, Cmd.none )

        LoggedPast ->
            ( { model | logForm = Nothing }, Cmd.none )

        OpenNewSupportNote projectId ->
            case Decode.decodeValue Decode.string resultValue of
                Ok path ->
                    let
                        ( state, request ) =
                            Support.noteCreated path (supportState projectId model)
                    in
                    supportRequest projectId request { model | support = Dict.insert projectId state model.support }

                Err _ ->
                    ( model, Cmd.none )


receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    case Decode.decodeValue hostEventDecoder value of
        Ok (SnapshotEvent snapshot) ->
            ( { model | snapshot = snapshot }, Cmd.none )

        Ok (StateEvent state) ->
            let
                -- A session finished or discarded elsewhere closes the wrap-up here too.
                wrappingUp =
                    model.wrappingUp && state.active /= Nothing
            in
            ( selectChecklist model.pendingChecklist (syncNotes state { model | state = state, wrappingUp = wrappingUp }), Cmd.none )

        Ok (SelectProjectEvent projectId) ->
            ( selectProject (Just projectId) model, Cmd.none )

        Ok (SelectChecklistEvent path) ->
            ( selectChecklist (Just path) model, Cmd.none )

        Ok (SessionSupportEvent materials) ->
            let
                followed before states =
                    case List.filter (\material -> material.projectId == before.projectId) materials of
                        after :: _ ->
                            Dict.update before.projectId (Maybe.map (Support.follow before after)) states

                        [] ->
                            states
            in
            ( { model | sessionSupport = materials, support = List.foldl followed model.support model.sessionSupport }, Cmd.none )

        Ok (WorkBalanceEvent balance) ->
            ( { model | workBalance = balance }, Cmd.none )

        Ok (Replied outcome) ->
            let
                ( pending, requests ) =
                    Host.resolve outcome.requestId model.requests
            in
            case ( outcome.result, pending ) of
                ( Err message, Just LoggedPast ) ->
                    -- Shown in the form, next to what has to change.
                    withLogForm { model | requests = requests } (\form -> ( { form | error = Just message }, Cmd.none ))

                ( Err message, _ ) ->
                    ( { model | requests = requests, error = Just message }, Cmd.none )

                ( Ok resultValue, _ ) ->
                    finish (Maybe.withDefault IgnoreReply pending) resultValue { model | requests = requests }

        Err error ->
            ( { model | error = Just (Decode.errorToString error) }, Cmd.none )



-- QUERIES


{-| Seconds focused so far, the same way the host counts them.
-}
focused : Model -> Active -> Int
focused model active =
    let
        running =
            case active.resumedAtMs of
                Just resumedAt ->
                    toFloat (max 0 (model.nowMs - resumedAt)) / 1000

                Nothing ->
                    0
    in
    min (active.plannedMinutes * 60) (floor (active.focusedBefore + running))


remaining : Model -> Active -> Int
remaining model active =
    active.plannedMinutes * 60 - focused model active


openProjects : Model -> List Project
openProjects model =
    List.filter (\project -> ProjectStatus.isOpen project.status) model.snapshot.projects


subjectSuggestions : Model -> List Subject
subjectSuggestions model =
    (if Ui.matches (Picker.query model.subject) [ focusTitle, "focus", "★" ] then
        [ OnFocus ]

     else
        []
    )
        ++ List.map OnProject (projectSuggestions model (Picker.query model.subject))
        ++ (model.state.checklists
                |> List.filter (\checklist -> Ui.matches (Picker.query model.subject) [ checklist.title, "checklist" ])
                |> List.take 10
                |> List.map OnChecklist
           )


subjectLabel : Model -> Subject -> String
subjectLabel model subject =
    case subject of
        OnProject project ->
            Hierarchy.breadcrumb model.snapshot.projects project

        OnChecklist checklist ->
            checklist.title

        OnFocus ->
            focusTitle


subjectHint : Model -> Subject -> Maybe String
subjectHint model subject =
    case subject of
        OnProject project ->
            Hierarchy.area model.snapshot.projects project

        OnChecklist _ ->
            Just "Checklist"

        OnFocus ->
            Just ("★ " ++ Ui.plural (List.length (focusActions model)) "Action" ++ ", any Project")


{-| What the Actions in focus are called as a subject; the host files their sessions under it too.
-}
focusTitle : String
focusTitle =
    "Actions in focus"


{-| The open Actions in focus, from every Project: those starred themselves, then the step of each
Project in focus; in each, Next Actions first, then by rank.
-}
focusActions : Model -> List Action
focusActions model =
    model.snapshot.actions
        |> List.filter Data.inFocus
        |> List.sortBy
            (\action ->
                ( if action.status == ActionStatus.Next then
                    0

                  else
                    1
                , Maybe.withDefault 999999 action.priority
                , action.created
                )
            )
        |> Data.focusFirst


{-| An Action's Project, named on its card where Actions of several Projects are listed:
from the top-level Project down.
-}
actionProjectName : Model -> Action -> Maybe (List Project)
actionProjectName model action =
    action.projectId
        |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects)
        |> Maybe.map (Hierarchy.lineage model.snapshot.projects)


projectSuggestions : Model -> String -> List Project
projectSuggestions model query =
    let
        known =
            Hierarchy.paths model.snapshot.projects
    in
    openProjects model
        |> List.map (\project -> ( project, Hierarchy.pathOf known project ))
        |> List.filter
            (\( project, path ) ->
                Ui.matches query
                    [ project.title, path.breadcrumb, Maybe.withDefault "" path.area ]
            )
        |> List.map
            (\( project, path ) ->
                ( project
                , ( if project.status == ProjectStatus.Active then
                        0

                    else
                        1
                  , path.breadcrumb
                  )
                )
            )
        |> List.sortBy Tuple.second
        |> List.take 30
        |> List.map Tuple.first


nextActions : Model -> ProjectId -> List Action
nextActions model projectId =
    model.snapshot.actions
        |> List.filter (\action -> action.projectId == Just projectId && action.status == ActionStatus.Next)
        |> List.sortBy (\action -> ( Maybe.withDefault 999999 action.priority, action.created ))
        |> Data.focusFirst


{-| One level of a Project tree as a session shows it: the Project, how deep it sits
below the chosen one, and its Next Actions.
-}
type alias TreeLevel =
    { project : Project, depth : Int, actions : List Action }


{-| The chosen Project and every Active Project below it, depth first in board order,
each with its Next Actions: a session on a Project may be spent anywhere in its tree.
-}
projectTree : Model -> Project -> List TreeLevel
projectTree model root =
    let
        visit depth seen project =
            if Set.member project.id seen then
                []

            else
                let
                    children =
                        model.snapshot.projects
                            |> List.filter (\child -> child.parentProjectId == Just project.id && child.status == ProjectStatus.Active)
                            |> List.sortWith Hierarchy.compareByOrder
                in
                { project = project, depth = depth, actions = nextActions model project.id }
                    :: List.concatMap (visit (depth + 1) (Set.insert project.id seen)) children
    in
    visit 0 Set.empty root


{-| A tree's Next Actions, grouped under the sub-projects they belong to. The chosen
Project's own come first, without a heading; a sub-project with none still shows,
so what is active in the tree is all in view.
-}
treeActionsView : List TreeLevel -> (Action -> Html Msg) -> List (Html Msg)
treeActionsView levels row =
    List.concatMap
        (\level ->
            if level.depth == 0 then
                if List.isEmpty level.actions then
                    []

                else
                    [ div [ class "dg-sitting-cards" ] (List.map row level.actions) ]

            else
                [ div [ class "dg-sitting-subproject", Ui.cssVariable "--dg-depth" (String.fromInt (level.depth - 1)) ]
                    [ span [ class "dg-sitting-subproject-title" ] [ text ("↳ " ++ level.project.title) ]
                    , if List.isEmpty level.actions then
                        span [ class "dg-sitting-hint" ] [ text "No Next Actions" ]

                      else
                        div [ class "dg-sitting-cards" ] (List.map row level.actions)
                    ]
                ]
        )
        levels


scopedSessions : Model -> List Session
scopedSessions model =
    case ( model.scope, scopeSubject model ) of
        ( ThisSubject, Just key ) ->
            List.filter (\session -> sessionKey session == key) model.state.sessions

        _ ->
            model.state.sessions


scopeSubject : Model -> Maybe SubjectKey
scopeSubject model =
    case model.state.active of
        Just active ->
            case active.checklist of
                Just checklist ->
                    Just (ChecklistKey checklist.path)

                Nothing ->
                    if active.inFocus then
                        Just FocusKey

                    else
                        Just (ProjectKey active.projectId)

        Nothing ->
            Picker.selection model.subject |> Maybe.map subjectKey


sessionKey : Session -> SubjectKey
sessionKey session =
    case session.checklistPath of
        Just path ->
            ChecklistKey path

        Nothing ->
            if session.inFocus then
                FocusKey

            else
                ProjectKey session.projectId



bodyId : String
bodyId =
    "dg-sitting-body"


{-| Start sits below a form that can be long, and the clock is at the top.
-}
scrollToTop : Cmd Msg
scrollToTop =
    Task.attempt (\_ -> NoOp) (Browser.Dom.setViewportOf bodyId 0 0)



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "dg-view dg-sitting-view" ]
        [ header [ class "dg-view-header" ]
            [ div [ class "dg-view-title" ] [ h2 [] [ text "Sitting" ] ] ]
        , Ui.maybeView model.error (\message -> div [ class "dg-panel dg-error" ] [ text message ])
        , div [ id bodyId, class "dg-sitting-body" ]
            [ case model.state.active of
                Just active ->
                    if model.wrappingUp || remaining model active <= 0 then
                        wrapUpView model active

                    else
                        runningView model active

                Nothing ->
                    setupView model
            , historyView model
            ]
        , Ui.maybeView model.logForm (logFormView model)
        ]


setupView : Model -> Html Msg
setupView model =
    let
        selected =
            Picker.selection model.subject

        -- What Start still waits for, said beside the button.
        missing =
            List.filterMap identity
                [ if selected == Nothing then
                    Just "what it's for (a Project, a checklist or focus)"

                  else
                    Nothing
                , if String.isEmpty (String.trim model.intention) then
                    Just "an intention"

                  else
                    Nothing
                , if plannedMinutes model == Nothing then
                    Just "a length from 1 to 180 minutes"

                  else
                    Nothing
                ]

        ready =
            List.isEmpty missing
    in
    section [ class "dg-sitting-card" ]
        [ h3 [] [ text "New Sitting" ]
        , focusResetOffer model
        , div [ class "dg-sitting-field" ]
            [ span [ class "dg-sitting-label" ] [ text "Project, checklist or focus" ]
            , Picker.view
                (Picker.config
                    { placeholder = "Search Projects, checklists, focus…"
                    , label = subjectLabel model
                    , hint = subjectHint model
                    , tag = SubjectPicker
                    }
                )
                (subjectSuggestions model)
                model.subject
            ]
        , case selected of
            Just (OnProject project) ->
                focusPicker model project

            Just (OnChecklist checklist) ->
                p [ class "dg-muted" ]
                    [ text (Ui.plural checklist.itemCount "item" ++ ", to tick off while the timer runs. A run under way goes on; otherwise one starts.") ]

            Just OnFocus ->
                focusActionsPicker model

            Nothing ->
                text ""
        , div [ class "dg-sitting-field" ]
            [ label [ class "dg-sitting-label", for "dg-sitting-intention" ] [ text "Intention" ]
            , textarea
                [ id "dg-sitting-intention"
                , rows 3
                , value model.intention
                , placeholder ("What will be true at the end of these " ++ model.minutes ++ " minutes?")
                , onInput IntentionChanged
                , Ui.onModEnter
                    (if ready then
                        Start

                     else
                        NoOp
                    )
                ]
                []
            ]
        , div [ class "dg-sitting-start" ]
            [ if ready then
                text ""

              else
                span [ class "dg-sitting-missing" ] [ text ("Still needs " ++ String.join " and " missing) ]
            , label [ class "dg-sitting-minutes" ]
                [ input
                    [ type_ "number"
                    , Html.Attributes.min "1"
                    , Html.Attributes.max "180"
                    , value model.minutes
                    , onInput MinutesChanged
                    ]
                    []
                , span [] [ text "minutes" ]
                ]
            , button [ class "mod-cta", disabled (not ready), onClick Start ] [ text "Start Sitting" ]
            ]
        ]


{-| The Focus Reset checklist, one click from being chosen. Usually a quiet line; right
after a session stopped early, when scattered focus is the likeliest reason, it says so.
Nothing while it is already chosen.
-}
focusResetOffer : Model -> Html Msg
focusResetOffer model =
    let
        checklist =
            model.state.focusReset
                |> Maybe.andThen (\path -> List.filter (\choice -> choice.path == path) model.state.checklists |> List.head)

        chosen path =
            Maybe.map subjectKey (Picker.selection model.subject) == Just (ChecklistKey path)

        stoppedEarly path =
            case List.head model.state.sessions of
                Just session ->
                    session.stoppedEarly && session.day == model.state.today && session.checklistPath /= Just path

                Nothing ->
                    False
    in
    case checklist of
        Just reset ->
            if chosen reset.path then
                text ""

            else
                let
                    choose =
                        button [ class "dg-sitting-project-link dg-flat-button", onClick (ChooseFocusReset reset.path) ]
                in
                if stoppedEarly reset.path then
                    p [ class "dg-sitting-reset is-prominent" ]
                        [ text "The last Sitting ended early. If your focus is scattered, regroup first: "
                        , choose [ text ("run " ++ reset.title) ]
                        , text "."
                        ]

                else
                    p [ class "dg-sitting-reset" ]
                        [ text "Scattered? "
                        , choose [ text (reset.title ++ " first") ]
                        ]

        Nothing ->
            text ""


{-| The Next Actions of the Project and its active sub-projects, as the Action Board's
cards, any of which can be picked as this session's focus. A context narrows them to
what can be done where you are.
-}
focusPicker : Model -> Project -> Html Msg
focusPicker model project =
    let
        levels =
            projectTree model project

        narrowed =
            model.contextFilter /= Nothing || model.modeFilter /= Nothing

        matches =
            matchesFilters model

        shown =
            levels
                |> List.map (\level -> { level | actions = List.filter matches level.actions })
                -- Narrowed to a context or mode, a sub-project without such Actions has nothing to offer here.
                |> List.filter (\level -> level.depth == 0 || not narrowed || not (List.isEmpty level.actions))

        none =
            List.all (.actions >> List.isEmpty) shown

        card action =
            ActionCard.view
                { today = model.snapshot.today
                , selected = Set.member action.id model.focusIds
                , done = False
                , select = ToggleFocus action.id
                , selectLabel = "Focus on"
                , project = Nothing
                , openUrl = \url -> Send (Command.OpenLink url)
                , openNote = \link -> Send (Command.OpenNoteLink link action.file.path)
                }
                action

        levelView entry =
            if entry.depth == 0 then
                if List.isEmpty entry.actions then
                    []

                else
                    [ div [ class "dg-sitting-cards" ] (List.map card entry.actions) ]

            else
                [ div [ class "dg-sitting-subproject", Ui.cssVariable "--dg-depth" (String.fromInt (entry.depth - 1)) ]
                    [ span [ class "dg-sitting-subproject-title" ] [ text ("↳ " ++ entry.project.title) ]
                    , if List.isEmpty entry.actions then
                        span [ class "dg-sitting-hint" ] [ text "No Next Actions" ]

                      else
                        div [ class "dg-sitting-cards" ] (List.map card entry.actions)
                    ]
                ]
    in
    div [ class "dg-sitting-field" ]
        (div [ class "dg-sitting-field-heading" ]
            [ span [ class "dg-sitting-label" ] [ text "Next Actions" ]
            , filtersView model (List.concatMap .actions levels)
            ]
            :: (if none then
                    [ p [ class "dg-muted" ]
                        [ text
                            (if narrowed then
                                noneMatching model "No Next Actions" ++ " in this Project."

                             else
                                "This Project has no Next Actions. The intention can say what the Sitting is for."
                            )
                        ]
                    ]

                else
                    List.concatMap levelView shown
               )
            ++ [ if none then
                    text ""

                 else
                    small "Tick the ones this Sitting is for, if any."
               ]
        )


{-| Whether an Action fits the context and mode chosen to narrow the lists. The same choice
holds on the start screen and while the session runs.
-}
matchesFilters : Model -> Action -> Bool
matchesFilters model action =
    (case model.contextFilter of
        Just context ->
            action.context == Just context

        Nothing ->
            True
    )
        && (case model.modeFilter of
                Just mode ->
                    action.mode == Just mode

                Nothing ->
                    True
           )


{-| The context and mode menus for a list of Actions, each only when the list uses one.
-}
filtersView : Model -> List Action -> Html Msg
filtersView model actions =
    let
        -- The chosen one stays a choice even when the list no longer has it, so it can be cleared.
        contexts =
            (List.filterMap .context actions ++ Maybe.withDefault [] (Maybe.map List.singleton model.contextFilter)) |> Ui.uniqueSorted

        modes =
            (List.filterMap .mode actions ++ Maybe.withDefault [] (Maybe.map List.singleton model.modeFilter)) |> Ui.uniqueSorted
    in
    div [ class "dg-sitting-filters" ]
        [ if List.isEmpty contexts then
            text ""

          else
            Ui.labelled "Context"
                (Html.select [ class "dropdown", onInput SetContextFilter ]
                    (Html.option [ value "", Html.Attributes.selected (model.contextFilter == Nothing) ] [ text "All contexts" ]
                        :: List.map
                            (\context -> Html.option [ value context, Html.Attributes.selected (model.contextFilter == Just context) ] [ text ("📍 " ++ context) ])
                            contexts
                    )
                )
        , if List.isEmpty modes then
            text ""

          else
            Ui.labelled "Mode"
                (Html.select [ class "dropdown", onInput SetModeFilter ]
                    (Html.option [ value "", Html.Attributes.selected (model.modeFilter == Nothing) ] [ text "All modes" ]
                        :: List.map
                            (\mode -> Html.option [ value mode, Html.Attributes.selected (model.modeFilter == Just mode) ] [ text (Mode.label mode) ])
                            modes
                    )
                )
        ]


{-| "No Next Actions 📍 home in the mode focused": what a narrowed list is missing.
-}
noneMatching : Model -> String -> String
noneMatching model what =
    what
        ++ Maybe.withDefault "" (Maybe.map (\context -> " 📍 " ++ context) model.contextFilter)
        ++ Maybe.withDefault "" (Maybe.map (\mode -> " in the mode " ++ mode) model.modeFilter)


{-| The Actions in focus, from every Project, as cards naming their Project; any of them can
be picked as this session's, narrowed by context and mode like a Project's.
-}
focusActionsPicker : Model -> Html Msg
focusActionsPicker model =
    let
        actions =
            focusActions model

        shown =
            List.filter (matchesFilters model) actions

        card action =
            ActionCard.view
                { today = model.snapshot.today
                , selected = Set.member action.id model.focusIds
                , done = False
                , select = ToggleFocus action.id
                , selectLabel = "Work on"
                , project = actionProjectName model action
                , openUrl = \url -> Send (Command.OpenLink url)
                , openNote = \link -> Send (Command.OpenNoteLink link action.file.path)
                }
                action
    in
    div [ class "dg-sitting-field" ]
        (div [ class "dg-sitting-field-heading" ]
            [ span [ class "dg-sitting-label" ] [ text "Actions in focus" ]
            , filtersView model actions
            ]
            :: (if List.isEmpty actions then
                    [ p [ class "dg-muted" ]
                        [ text "No Actions are in focus. Mark some with F on the Action Board, or ★ in an Action's menu. The intention can still say what the Sitting is for." ]
                    ]

                else if List.isEmpty shown then
                    [ p [ class "dg-muted" ] [ text (noneMatching model "No Actions in focus" ++ ".") ] ]

                else
                    [ div [ class "dg-sitting-cards" ] (List.map card shown)
                    , small "Tick the ones this Sitting is for, if any."
                    ]
               )
        )


runningView : Model -> Active -> Html Msg
runningView model active =
    let
        left =
            remaining model active

        paused =
            active.resumedAtMs == Nothing

        progress =
            toFloat (focused model active) / toFloat (active.plannedMinutes * 60) * 100
    in
    section [ classList [ ( "dg-sitting-card dg-sitting-running", True ), ( "has-backdrop", active.imageUrl /= "" ) ] ]
        [ if active.imageUrl == "" then
            text ""

          else
            -- The Project's cover, blurred and faint: a sense of what this is for, never competing with the clock.
            div [ class "dg-sitting-backdrop", attribute "aria-hidden" "true", style "background-image" ("url(\"" ++ active.imageUrl ++ "\")") ] []
        , div [ class "dg-sitting-project" ]
            [ span [] [ text ("Since " ++ active.startedTime) ]
            , subjectLink active
            ]
        , div [ classList [ ( "dg-sitting-clock", True ), ( "is-paused", paused ) ], attribute "role" "timer", attribute "aria-live" "off" ]
            [ text (Ui.timer left)
            , if paused then
                span [ class "dg-sitting-paused" ] [ text "Paused" ]

              else
                text ""
            ]
        , div [ class "dg-progress-track" ] [ span [ style "width" (String.fromFloat progress ++ "%") ] [] ]
        , -- Right below the clock: under the Actions and Support Material they were off the screen.
          div [ class "dg-sitting-controls" ]
            [ if paused then
                button [ class "mod-cta", onClick Resume ] [ text "Resume" ]

              else
                button [ onClick Pause ] [ text "Pause" ]
            , button [ onClick FinishEarly ] [ text "Finish early" ]
            , soundChoice model
            , button [ class "dg-quiet-danger", onClick Discard ] [ text "Discard" ]
            ]
        , blockquote active.intention
        , notesView model
        , sessionActions model active
        , sessionSupportView model active
        ]


{-| A place to put a thought down without leaving the session, e.g. while an agent works.
It is the reflection, begun early: the wrap-up shows the same text to finish.
-}
notesView : Model -> Html Msg
notesView model =
    div [ class "dg-sitting-field" ]
        [ label [ class "dg-sitting-label", for "dg-sitting-notes" ] [ text "Notes" ]
        , textarea
            [ id "dg-sitting-notes"
            , rows 3
            , value model.reflection
            , placeholder "A thought to park, what you're waiting for, what to try next…"
            , onInput ReflectionChanged
            , onBlur (SaveNotes model.notesEdits)
            ]
            []
        , small "Kept with the Sitting and offered as its reflection when it ends."
        ]


{-| Takes the running session's notes from the host: when it starts, when another device
changed them, or when it ends, unless something typed here hasn't been saved yet.
-}
syncNotes : SittingState -> Model -> Model
syncNotes state model =
    case state.active of
        Just active ->
            if model.reflection == model.notesSynced then
                { model | reflection = active.notes, notesSynced = active.notes }

            else
                { model | notesSynced = active.notes }

        Nothing ->
            { model | reflection = "", notesSynced = "" }


subjectLink : Active -> Html Msg
subjectLink active =
    case active.checklist of
        Just checklist ->
            button [ class "dg-flat-button dg-sitting-project-link", onClick (Send (Command.OpenChecklistRun checklist.runId)) ]
                [ text ("Checklist: " ++ active.projectTitle) ]

        Nothing ->
            if active.inFocus then
                span [ class "dg-sitting-project-link" ] [ text ("★ " ++ active.projectTitle) ]

            else
                button [ class "dg-flat-button dg-sitting-project-link", onClick (Send (Command.ShowProject active.projectId)) ]
                    [ text active.projectTitle ]


{-| What plays while the timer runs: nothing, a ticking clock, or the sound folder.
-}
soundChoice : Model -> Html Msg
soundChoice model =
    Ui.labelled "Sound while focusing"
        (Html.select [ class "dropdown dg-sitting-sound", onInput (Command.SetSound >> Send) ]
            (List.map
                (\( key, name ) -> Html.option [ value key, Html.Attributes.selected (model.state.sound == key) ] [ text name ])
                [ ( "off", "🔇 No sound" )
                , ( "ticking", "⏱ Ticking" )
                , ( "folder"
                  , "🎧 "
                        ++ (if String.isEmpty model.state.soundFolder then
                                "Sound folder"

                            else
                                model.state.soundFolder
                           )
                  )
                ]
            )
        )


{-| What can be ticked off without leaving the timer: the checklist's items, or the
Actions picked for this session and then the Project's other Next Actions.
-}
sessionActions : Model -> Active -> Html Msg
sessionActions model active =
    case active.checklist of
        Just checklist ->
            case model.state.checklistRun of
                Just run ->
                    if run.id == checklist.runId then
                        div [ class "dg-sitting-field" ]
                            [ span [ class "dg-sitting-label" ] [ text "Checklist" ]
                            , Checklist.itemsView
                                { mark = \key state -> Send (Command.MarkChecklistItem { runId = run.id, key = key, state = state })
                                , capture = Nothing
                                , readOnly = False
                                }
                                run
                            ]

                    else
                        text ""

                Nothing ->
                    text ""

        Nothing ->
            if active.inFocus then
                focusSessionActions model active

            else
                projectActions model active


{-| A session on the Actions in focus: the ones picked for it, then the rest in focus,
each naming its Project; ticking one completes it.
-}
focusSessionActions : Model -> Active -> Html Msg
focusSessionActions model active =
    let
        byId =
            Dict.fromList (List.map (\action -> ( action.id, action )) model.snapshot.actions)

        picked =
            List.filterMap (\actionId -> Dict.get actionId byId) active.focusActionIds

        others =
            focusActions model |> List.filter (\action -> not (List.member action.id active.focusActionIds))

        row action =
            ActionCard.view
                { today = model.snapshot.today
                , selected = False
                , done = action.status == ActionStatus.Done
                , select = \_ -> CompleteAction action.id
                , selectLabel = "Done"
                , project = actionProjectName model action
                , openUrl = \url -> Send (Command.OpenLink url)
                , openNote = \link -> Send (Command.OpenNoteLink link action.file.path)
                }
                action
    in
    div [ class "dg-sitting-field" ]
        (List.concat
            [ if List.isEmpty picked then
                []

              else
                [ span [ class "dg-sitting-label" ] [ text "This Sitting" ]
                , div [ class "dg-sitting-cards" ] (List.map row picked)
                ]
            , if List.isEmpty others then
                []

              else
                [ div [ class "dg-sitting-field-heading" ]
                    [ span [ class "dg-sitting-label" ]
                        [ text
                            (if List.isEmpty picked then
                                "Actions in focus"

                             else
                                "Other Actions in focus"
                            )
                        ]
                    , filtersView model others
                    ]
                , case List.filter (matchesFilters model) others of
                    [] ->
                        p [ class "dg-muted" ] [ text (noneMatching model "No other Actions in focus" ++ ".") ]

                    shown ->
                        div [ class "dg-sitting-cards" ] (List.map row shown)
                ]
            ]
        )


projectActions : Model -> Active -> Html Msg
projectActions model active =
    let
        byId =
            Dict.fromList (List.map (\action -> ( action.id, action )) model.snapshot.actions)

        picked =
            List.filterMap (\actionId -> Dict.get actionId byId) active.focusActionIds

        -- The rest of the tree's Next Actions, grouped as on the start screen.
        levels =
            Data.findProject active.projectId model.snapshot.projects
                |> Maybe.map (projectTree model)
                |> Maybe.withDefault []
                |> List.map (\level -> { level | actions = List.filter (\action -> not (List.member action.id active.focusActionIds)) level.actions })

        others =
            List.concatMap .actions levels

        -- Cards as on the start screen, with energy, context and dates; ticking one completes the Action.
        row action =
            ActionCard.view
                { today = model.snapshot.today
                , selected = False
                , done = action.status == ActionStatus.Done
                , select = \_ -> CompleteAction action.id
                , selectLabel = "Done"
                , project = Nothing
                , openUrl = \url -> Send (Command.OpenLink url)
                , openNote = \link -> Send (Command.OpenNoteLink link action.file.path)
                }
                action
    in
    div [ class "dg-sitting-field" ]
        (List.concat
            [ if List.isEmpty picked then
                []

              else
                [ span [ class "dg-sitting-label" ] [ text "Focus" ]
                , div [ class "dg-sitting-cards" ] (List.map row picked)
                ]
            , if List.isEmpty others then
                []

              else
                div [ class "dg-sitting-field-heading" ]
                    [ span [ class "dg-sitting-label" ]
                        [ text
                            (if List.isEmpty picked then
                                "Next Actions"

                             else
                                "Other Next Actions"
                            )
                        ]
                    , filtersView model others
                    ]
                    :: (case
                            levels
                                |> List.map (\level -> { level | actions = List.filter (matchesFilters model) level.actions })
                                -- While the timer runs, only sub-projects with something left to tick.
                                |> List.filter (\level -> not (List.isEmpty level.actions))
                        of
                            [] ->
                                [ p [ class "dg-muted" ] [ text (noneMatching model "No other Next Actions" ++ ".") ] ]

                            shown ->
                                treeActionsView shown row
                       )
            ]
        )


{-| The Support Material of the session's Project and its Active sub-projects, each folded
to one line until it is opened, so the clock and the Actions stay in view. The session's
own Project is always listed, so material can be added to it; a sub-project only when it
has some.
-}
sessionSupportView : Model -> Active -> Html Msg
sessionSupportView model active =
    let
        materials =
            Dict.fromList (List.map (\material -> ( material.projectId, material )) model.sessionSupport)

        blocks =
            Data.findProject active.projectId model.snapshot.projects
                |> Maybe.map (projectTree model)
                |> Maybe.withDefault []
                |> List.filterMap
                    (\level ->
                        Dict.get level.project.id materials
                            |> Maybe.andThen
                                (\material ->
                                    if level.depth == 0 || not (Support.isEmpty material) then
                                        Just (supportBlock model level.project material)

                                    else
                                        Nothing
                                )
                    )
    in
    if active.checklist /= Nothing || List.isEmpty blocks then
        text ""

    else
        div [ class "dg-sitting-field dg-sitting-support" ]
            (span [ class "dg-sitting-label" ] [ text "Support material" ] :: blocks)


supportBlock : Model -> Project -> Support.Material -> Html Msg
supportBlock model project material =
    let
        open =
            Set.member project.id model.supportOpen
    in
    article [ classList [ ( "dg-sitting-support-block", True ), ( "is-open", open ) ] ]
        [ button
            [ class "dg-sitting-support-toggle dg-flat-button"
            , onClick (ToggleSupportBlock project.id)
            , attribute "aria-expanded" (Ui.boolAttribute open)
            ]
            [ span [ attribute "aria-hidden" "true" ]
                [ text
                    (if open then
                        "▾"

                     else
                        "▸"
                    )
                ]
            , strong [] [ text project.title ]
            , span [ class "dg-sitting-hint" ] [ text (Support.describe material) ]
            ]
        , if open then
            div [ class "dg-sitting-support-body" ]
                (List.map (Html.map (SupportMsg project.id)) (Support.view material (supportState project.id model)))

          else
            text ""
        ]


wrapUpView : Model -> Active -> Html Msg
wrapUpView model active =
    let
        timeUp =
            remaining model active <= 0
    in
    section [ class "dg-sitting-card dg-sitting-wrapup" ]
        [ h3 []
            [ text
                (if timeUp then
                    "Time's up — how did it go?"

                 else
                    "Finishing early — how did it go?"
                )
            ]
        , div [ class "dg-sitting-project" ]
            [ -- Rounded as the History shows it (`focusedMinutes` in `protocol.ts`).
              span [] [ text (String.fromInt (round (toFloat (focused model active) / 60)) ++ " of " ++ String.fromInt active.plannedMinutes ++ " minutes on") ]
            , strong [] [ text active.projectTitle ]
            ]
        , blockquote active.intention
        , outcomeChoice "dg-sitting-outcome-label" model.outcome ChooseOutcome
        , div [ class "dg-sitting-field" ]
            [ label [ class "dg-sitting-label", for "dg-sitting-reflection" ] [ text "Reflection (optional)" ]
            , textarea
                [ id "dg-sitting-reflection"
                , rows 3
                , value model.reflection
                , placeholder "What got done? What got in the way? What comes next?"
                , onInput ReflectionChanged
                , Ui.onModEnter Finish
                ]
                []
            ]
        , div [ class "dg-sitting-controls" ]
            [ button [ class "mod-cta", onClick Finish ] [ text "Save Sitting" ]
            , if timeUp then
                text ""

              else
                button [ onClick KeepGoing ] [ text "Keep going" ]
            , button [ class "dg-quiet-danger", onClick Discard ] [ text "Discard" ]
            ]
        , sessionActions model active
        , sessionSupportView model active
        ]


{-| The outcome buttons; `labelId` names the hidden label, so two groups can share a page.
-}
outcomeChoice : String -> Maybe SittingOutcome -> (SittingOutcome -> Msg) -> Html Msg
outcomeChoice labelId chosen choose =
    div []
        [ span [ id labelId, class "dg-sr-only" ] [ text "Outcome" ]
        , div [ class "dg-sitting-outcomes", attribute "role" "radiogroup", attribute "aria-labelledby" labelId ]
            (List.map
                (\outcome ->
                    button
                        [ classList [ ( "dg-sitting-outcome", True ), ( "is-active", chosen == Just outcome ) ]
                        , attribute "role" "radio"
                        , attribute "aria-checked" (Ui.boolAttribute (chosen == Just outcome))
                        , onClick (choose outcome)
                        ]
                        [ text (Outcome.symbol outcome ++ " " ++ Outcome.label outcome) ]
                )
                Outcome.all
            )
        ]


blockquote : String -> Html msg
blockquote intention =
    div [ class "dg-sitting-intention" ] [ span [] [ text "Intention" ], p [] [ text intention ] ]


small : String -> Html msg
small hint =
    span [ class "dg-sitting-hint" ] [ text hint ]



-- HISTORY


historyView : Model -> Html Msg
historyView model =
    let
        sessions =
            scopedSessions model

        total list =
            List.map .focusedMinutes list |> List.sum

        today =
            List.filter (\session -> session.day == model.state.today) sessions

        week =
            List.filter (\session -> session.day >= model.state.weekStart) sessions

        shown =
            List.take model.historyLimit sessions

        days =
            groupByDay shown

    in
    section [ class "dg-sitting-history" ]
        [ div [ class "dg-sitting-history-heading" ]
            [ h3 [] [ text "History" ]
            , div [ class "dg-sitting-scope", attribute "role" "group", attribute "aria-labelledby" "dg-sitting-scope-label" ]
                [ span [ id "dg-sitting-scope-label", class "dg-sr-only" ] [ text "Show Sittings for" ]
                , scopeButton model
                    ThisSubject
                    (case scopeSubject model of
                        Just (ChecklistKey _) ->
                            "This checklist"

                        Just FocusKey ->
                            "Actions in focus"

                        _ ->
                            "This Project"
                    )
                    (scopeSubject model == Nothing)
                , scopeButton model AllSessions "All" False
                ]
            , button [ id logButtonId, onClick OpenLog ] [ text "Log a past Sitting…" ]
            ]
        , div [ class "dg-sitting-totals" ]
            [ totalTile "Today" today (total today)
            , totalTile "This week" week (total week)
            , totalTile "All time" sessions (total sessions)
            ]
        , workBalanceView model.workBalance
        , if List.isEmpty sessions then
            Ui.emptyState Ui.Seedling "No finished Sittings yet" "Each one you finish is listed here, by day, with what it was for."

          else
            div [ class "dg-sitting-days" ] (List.map (dayView model) days)
        , if List.length sessions > model.historyLimit then
            button [ class "dg-sitting-more", onClick ShowMore ] [ text "Show more" ]

          else
            text ""
        ]


{-| A session that happened without the timer: when, how long, on what, and how it went.
It counts in the totals like any other but is never sent to mite.
-}
logFormView : Model -> LogForm -> Html Msg
logFormView model form =
    let
        save =
            if logCommand form == Nothing then
                NoOp

            else
                SaveLog
    in
    div [ class "dg-dialog-layer", tabindex -1, onEscape form ]
        [ section [ class "dg-sitting-card dg-sitting-log", attribute "role" "dialog", attribute "aria-labelledby" "dg-sitting-log-title" ]
            [ h3 [ id "dg-sitting-log-title" ] [ text "Log a past Sitting" ]
            , p [ class "dg-muted" ] [ text "For time spent without the timer. It counts in the totals but isn't sent to mite." ]
            , div [ class "dg-sitting-field" ]
                [ span [ class "dg-sitting-label" ] [ text "Project" ]
                , Picker.view
                    (Picker.config
                        { placeholder = "Search Projects…"
                        , label = Hierarchy.breadcrumb model.snapshot.projects
                        , hint = Hierarchy.area model.snapshot.projects
                        , tag = LogPicker
                        }
                        |> Picker.withInputId logProjectId
                    )
                    (projectSuggestions model (Picker.query form.project))
                    form.project
                ]
            , div [ class "dg-sitting-log-when" ]
                [ div [ class "dg-sitting-field" ]
                    [ label [ class "dg-sitting-label", for "dg-sitting-log-day" ] [ text "Day" ]
                    , input [ id "dg-sitting-log-day", type_ "date", Html.Attributes.max model.state.today, value form.day, onInput (LogChanged LogDay) ] []
                    ]
                , div [ class "dg-sitting-field" ]
                    [ label [ class "dg-sitting-label", for "dg-sitting-log-time" ] [ text "Started at" ]
                    , input [ id "dg-sitting-log-time", type_ "time", value form.time, onInput (LogChanged LogTime) ] []
                    ]
                , div [ class "dg-sitting-field" ]
                    [ label [ class "dg-sitting-label", for "dg-sitting-log-minutes" ] [ text "Minutes" ]
                    , input
                        [ id "dg-sitting-log-minutes"
                        , type_ "number"
                        , Html.Attributes.min "1"
                        , Html.Attributes.max "180"
                        , value form.minutes
                        , onInput (LogChanged LogMinutes)
                        ]
                        []
                    ]
                ]
            , div [ class "dg-sitting-field" ]
                [ label [ class "dg-sitting-label", for "dg-sitting-log-intention" ] [ text "Intention" ]
                , textarea
                    [ id "dg-sitting-log-intention"
                    , rows 2
                    , value form.intention
                    , placeholder "What was the Sitting for?"
                    , onInput (LogChanged LogIntention)
                    , Ui.onModEnter save
                    ]
                    []
                ]
            , outcomeChoice "dg-sitting-log-outcome-label" form.outcome LogOutcome
            , div [ class "dg-sitting-field" ]
                [ label [ class "dg-sitting-label", for "dg-sitting-log-reflection" ] [ text "Reflection (optional)" ]
                , textarea
                    [ id "dg-sitting-log-reflection"
                    , rows 2
                    , value form.reflection
                    , onInput (LogChanged LogReflection)
                    , Ui.onModEnter save
                    ]
                    []
                ]
            , Ui.maybeView form.error (\message -> p [ class "dg-error" ] [ text message ])
            , div [ class "dg-sitting-controls" ]
                [ button [ class "mod-cta", disabled (save == NoOp), onClick SaveLog ] [ text "Save Sitting" ]
                , button [ onClick CloseLog ] [ text "Cancel" ]
                ]
            ]
        ]


logProjectId : String
logProjectId =
    "dg-sitting-log-project"


logButtonId : String
logButtonId =
    "dg-sitting-log-open"


{-| Escape closes the dialog, unless it is there to close the Project field's suggestions.
The layer takes the focus on a click beside the fields (tabindex), so Escape still reaches it.
-}
onEscape : LogForm -> Html.Attribute Msg
onEscape form =
    Html.Events.on "keydown"
        (Decode.field "key" Decode.string
            |> Decode.andThen
                (\key ->
                    if key == "Escape" && not form.project.open then
                        Decode.succeed CloseLog

                    else
                        Decode.fail "not this dialog's key"
                )
        )


scopeButton : Model -> Scope -> String -> Bool -> Html Msg
scopeButton model scope caption unavailable =
    let
        active =
            model.scope == scope && not unavailable
    in
    button
        [ classList [ ( "is-active", active ) ]
        , attribute "aria-pressed" (Ui.boolAttribute active)
        , disabled unavailable
        , onClick (SetScope scope)
        ]
        [ text caption ]


totalTile : String -> List Session -> Int -> Html msg
totalTile caption sessions minutes =
    div [ class "dg-sitting-total" ]
        [ span [] [ text caption ]
        , strong [] [ text (duration minutes) ]
        , span [] [ text (Ui.plural (List.length sessions) "Sitting") ]
        ]


{-| Everything logged in mite, not only Sittings, so it doesn't change with the History's scope.
Ahead or behind is said in words, not only by colour.
-}
workBalanceView : WorkBalance -> Html Msg
workBalanceView balance =
    let
        frame body footer =
            section [ class "dg-work-balance", attribute "aria-labelledby" "dg-work-balance-title" ]
                (span [ id "dg-work-balance-title", class "dg-work-balance-caption" ] [ text "Working time balance" ]
                    :: body
                    ++ [ div [ class "dg-work-balance-footer" ] footer ]
                )

        refresh caption busy =
            button [ class "dg-work-balance-refresh", disabled busy, onClick (Send Command.RefreshWorkBalance) ] [ text caption ]
    in
    case balance of
        BalanceOff ->
            text ""

        BalanceLoading ->
            frame [ p [ class "dg-muted" ] [ text "Reading your hours from mite…" ] ] []

        BalanceFailed message ->
            frame [ p [ class "dg-work-balance-error" ] [ text ("⚠ " ++ message) ] ] [ refresh "Try again" False ]

        BalanceReady ready ->
            let
                ( figure, standing ) =
                    signedHours ready.balanceMinutes

                -- What the balance would be if the day ended now: today's hours owed in full.
                ( withToday, standingWithToday ) =
                    signedHours (ready.balanceMinutes + ready.todayWorkedMinutes - ready.todayTargetMinutes)

                counted =
                    case ready.through of
                        Just through ->
                            "through " ++ Date.display through ++ ", counted from " ++ Date.display ready.start

                        Nothing ->
                            "counting starts " ++ Date.display ready.start

                today =
                    case ready.todayOff of
                        Just reason ->
                            "Today: " ++ hours ready.todayWorkedMinutes ++ " logged, nothing owed (" ++ reason ++ ")"

                        Nothing ->
                            "Today: " ++ hours ready.todayWorkedMinutes ++ " of " ++ hours ready.todayTargetMinutes
            in
            frame
                [ p [ class "dg-work-balance-figure" ]
                    [ strong [ classList [ ( "is-ahead", ready.balanceMinutes > 0 ), ( "is-behind", ready.balanceMinutes < 0 ) ] ] [ text figure ]
                    , span [] [ text (" " ++ standing ++ ", " ++ counted) ]
                    ]
                , p [ class "dg-work-balance-today" ] [ text today ]
                , p [ class "dg-work-balance-today" ] [ text ("Including today: " ++ withToday ++ " " ++ standingWithToday) ]
                , if ready.unsent > 0 then
                    p [ class "dg-muted" ]
                        [ text (Ui.plural ready.unsent "finished Sitting" ++ " not sent to mite yet, so not counted.") ]

                  else
                    text ""
                ]
                [ span [ class "dg-muted" ] [ text ("Read from mite at " ++ ready.checkedTime) ]
                , if ready.refreshing then
                    refresh "Reading…" True

                  else
                    refresh "Refresh" False
                ]


{-| A balance with its sign, and whether that is ahead or behind, in words.
-}
signedHours : Int -> ( String, String )
signedHours minutes =
    if minutes > 0 then
        ( "+" ++ hours minutes, "ahead" )

    else if minutes < 0 then
        ( "−" ++ hours (abs minutes), "behind" )

    else
        ( "0 h", "even" )


{-| `6 h`, `45 min`, `12 h 5 min`.
-}
hours : Int -> String
hours minutes =
    if minutes < 60 then
        String.fromInt minutes ++ " min"

    else if modBy 60 minutes == 0 then
        String.fromInt (minutes // 60) ++ " h"

    else
        String.fromInt (minutes // 60) ++ " h " ++ String.fromInt (modBy 60 minutes) ++ " min"


duration : Int -> String
duration minutes =
    if minutes < 60 then
        String.fromInt minutes ++ " min"

    else
        String.fromInt (minutes // 60) ++ " h " ++ String.fromInt (modBy 60 minutes) ++ " min"


{-| Sessions arrive newest first, so consecutive runs share a day.
-}
groupByDay : List Session -> List ( String, List Session )
groupByDay sessions =
    List.foldr
        (\session groups ->
            case groups of
                ( day, members ) :: rest ->
                    if day == session.day then
                        ( day, session :: members ) :: rest

                    else
                        ( session.day, [ session ] ) :: groups

                [] ->
                    [ ( session.day, [ session ] ) ]
        )
        []
        sessions


dayView : Model -> ( String, List Session ) -> Html Msg
dayView model ( day, sessions ) =
    div [ class "dg-sitting-day" ]
        [ div [ class "dg-sitting-day-heading" ]
            [ strong []
                [ text
                    (if day == model.state.today then
                        "Today"

                     else
                        Date.display day
                    )
                ]
            , span [] [ text (duration (List.map .focusedMinutes sessions |> List.sum)) ]
            ]
        , div [] (List.map (sessionView model) sessions)
        ]


sessionView : Model -> Session -> Html Msg
sessionView model session =
    article [ class "dg-sitting-session" ]
        [ span [ class "dg-sitting-session-time" ] [ text (session.startedTime ++ "–" ++ session.endedTime) ]
        , div [ class "dg-sitting-session-main" ]
            [ span [ class "dg-sitting-session-intention" ] [ text session.intention ]
            , div [ class "dg-sitting-session-meta" ]
                (List.concat
                    [ if model.scope == AllSessions || scopeSubject model == Nothing then
                        [ if session.checklistPath /= Nothing then
                            span [] [ text ("Checklist: " ++ session.projectTitle) ]

                          else if session.inFocus then
                            span [] [ text ("★ " ++ session.projectTitle) ]

                          else if Data.findProject session.projectId model.snapshot.projects /= Nothing then
                            button [ class "dg-flat-button dg-sitting-project-link", onClick (Send (Command.ShowProject session.projectId)) ]
                                [ text session.projectTitle ]

                          else
                            span [] [ text session.projectTitle ]
                        ]

                      else
                        []
                    , [ span [] [ text (String.fromInt session.focusedMinutes ++ " min") ] ]
                    , Ui.maybeList session.outcome (\outcome -> span [ class ("dg-sitting-outcome-" ++ Outcome.key outcome) ] [ text (Outcome.symbol outcome ++ " " ++ Outcome.label outcome) ])
                    , if session.stoppedEarly then
                        [ span [] [ text "Finished early" ] ]

                      else
                        []
                    , if session.manual then
                        [ span [] [ text "Logged afterwards" ] ]

                      else
                        []
                    , if session.completedActions > 0 then
                        [ span [] [ text (Ui.plural session.completedActions "Action" ++ " done") ] ]

                      else
                        []
                    ]
                )
            , if String.isEmpty session.reflection then
                text ""

              else
                p [ class "dg-sitting-session-reflection" ] [ text session.reflection ]
            ]
        ]



-- DECODING


flagsDecoder : Decoder Flags
flagsDecoder =
    Decode.map5 Flags
        (Decode.field "snapshot" Data.snapshotDecoder)
        (Decode.field "sitting" stateDecoder)
        (Decode.field "initialProjectId" (Decode.nullable Decode.string))
        (Decode.field "initialChecklistPath" (Decode.nullable Decode.string))
        (Decode.field "nowMs" Decode.int)


stateDecoder : Decoder SittingState
stateDecoder =
    Decode.succeed SittingState
        |> andMap (Decode.field "focusMinutes" Decode.int)
        |> andMap (Decode.field "active" (Decode.nullable activeDecoder))
        |> andMap (Decode.field "sessions" (Decode.list sessionDecoder))
        |> andMap (Decode.field "today" Decode.string)
        |> andMap (Decode.field "weekStart" Decode.string)
        |> andMap
            (Decode.field "checklists"
                (Decode.list
                    (Decode.map3 ChecklistChoice
                        (Decode.field "path" Decode.string)
                        (Decode.field "title" Decode.string)
                        (Decode.field "itemCount" Decode.int)
                    )
                )
            )
        |> andMap (Decode.field "checklistRun" (Decode.nullable Checklist.runDecoder))
        |> andMap (Decode.oneOf [ Decode.field "focusReset" (Decode.nullable Decode.string), Decode.succeed Nothing ])
        |> andMap (Decode.oneOf [ Decode.field "sound" Decode.string, Decode.succeed "off" ])
        |> andMap (Decode.oneOf [ Decode.field "soundFolder" Decode.string, Decode.succeed "" ])


activeDecoder : Decoder Active
activeDecoder =
    Decode.succeed Active
        |> andMap (Decode.field "id" Decode.string)
        |> andMap (Decode.field "projectId" Decode.string)
        |> andMap (Decode.field "projectTitle" Decode.string)
        |> andMap
            (Decode.field "checklist"
                (Decode.nullable
                    (Decode.map2 (\runId path -> { runId = runId, path = path })
                        (Decode.field "runId" Decode.string)
                        (Decode.field "path" Decode.string)
                    )
                )
            )
        |> andMap (Decode.oneOf [ Decode.field "inFocus" Decode.bool, Decode.succeed False ])
        |> andMap (Decode.field "intention" Decode.string)
        |> andMap (Decode.oneOf [ Decode.field "notes" Decode.string, Decode.succeed "" ])
        |> andMap (Decode.field "focusActionIds" (Decode.list Decode.string))
        |> andMap (Decode.field "completedActionIds" (Decode.list Decode.string))
        |> andMap (Decode.field "plannedMinutes" Decode.int)
        |> andMap (Decode.field "focusedBefore" Decode.float)
        |> andMap (Decode.field "resumedAtMs" (Decode.nullable Decode.int))
        |> andMap (Decode.field "startedTime" Decode.string)
        |> andMap (Decode.oneOf [ Decode.field "imageUrl" Decode.string, Decode.succeed "" ])


sessionDecoder : Decoder Session
sessionDecoder =
    Decode.succeed Session
        |> andMap (Decode.field "id" Decode.string)
        |> andMap (Decode.field "projectId" Decode.string)
        |> andMap (Decode.field "projectTitle" Decode.string)
        |> andMap (Decode.field "projectPath" Decode.string)
        |> andMap (Decode.field "checklistPath" (Decode.nullable Decode.string))
        |> andMap (Decode.oneOf [ Decode.field "inFocus" Decode.bool, Decode.succeed False ])
        |> andMap (Decode.field "intention" Decode.string)
        |> andMap (Decode.field "day" Decode.string)
        |> andMap (Decode.field "startedTime" Decode.string)
        |> andMap (Decode.field "endedTime" Decode.string)
        |> andMap (Decode.field "focusedMinutes" Decode.int)
        |> andMap (Decode.field "status" Decode.string |> Decode.map ((==) "stopped"))
        |> andMap (Decode.field "outcome" (Decode.nullable Outcome.decoder))
        |> andMap (Decode.field "reflection" Decode.string)
        |> andMap (Decode.field "completedActions" Decode.int)
        |> andMap (Decode.oneOf [ Decode.field "manual" Decode.bool, Decode.succeed False ])


andMap : Decoder a -> Decoder (a -> b) -> Decoder b
andMap =
    Decode.map2 (|>)


workBalanceDecoder : Decoder WorkBalance
workBalanceDecoder =
    Decode.field "state" Decode.string
        |> Decode.andThen
            (\state ->
                case state of
                    "off" ->
                        Decode.succeed BalanceOff

                    "loading" ->
                        Decode.succeed BalanceLoading

                    "error" ->
                        Decode.map BalanceFailed (Decode.field "message" Decode.string)

                    "ready" ->
                        Decode.succeed ReadyBalance
                            |> andMap (Decode.field "balanceMinutes" Decode.int)
                            |> andMap (Decode.field "through" (Decode.nullable Decode.string))
                            |> andMap (Decode.field "start" Decode.string)
                            |> andMap (Decode.field "todayWorkedMinutes" Decode.int)
                            |> andMap (Decode.field "todayTargetMinutes" Decode.int)
                            |> andMap (Decode.field "todayOff" (Decode.nullable Decode.string))
                            |> andMap (Decode.field "unsent" Decode.int)
                            |> andMap (Decode.field "checkedTime" Decode.string)
                            |> andMap (Decode.field "refreshing" Decode.bool)
                            |> Decode.map BalanceReady

                    _ ->
                        Decode.fail ("Unknown work balance state: " ++ state)
            )


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "snapshot" ->
                        Decode.map SnapshotEvent (Decode.field "snapshot" Data.snapshotDecoder)

                    "sitting" ->
                        Decode.map StateEvent (Decode.field "sitting" stateDecoder)

                    "select-project" ->
                        Decode.map SelectProjectEvent (Decode.field "projectId" Decode.string)

                    "select-checklist" ->
                        Decode.map SelectChecklistEvent (Decode.field "path" Decode.string)

                    "session-support" ->
                        Decode.map SessionSupportEvent (Decode.field "projects" (Decode.list Support.materialDecoder))

                    "work-balance" ->
                        Decode.map WorkBalanceEvent (Decode.field "balance" workBalanceDecoder)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )
