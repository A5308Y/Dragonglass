port module Projects exposing (main)

import Browser
import Browser.Dom
import Dict exposing (Dict)
import Gtd.ActionStatus as ActionStatus
import Gtd.Command.Projects as Command exposing (Command, MenuEntry(..))
import Gtd.Data as Data exposing (Action, Project, Snapshot)
import Gtd.Energy as Energy
import Gtd.Estimate as Estimate
import Gtd.Hierarchy as Hierarchy
import Gtd.Id exposing (ActionId, ProjectId)
import Gtd.Keys as Keys
import Gtd.Mode as Mode
import Gtd.ProjectStatus as ProjectStatus exposing (ProjectStatus)
import Gtd.Settings exposing (ProjectColumnsBy(..), ProjectSections(..))
import Gtd.Support as Support
import Gtd.Ui as Ui
import Kit.Date as Date
import Kit.Host as Host exposing (Requests)
import Kit.Links as Links
import Kit.Ranking as Ranking
import Kit.Ui as Ui
import Html exposing (Html, article, button, div, h2, h3, header, img, input, label, main_, node, option, p, section, select, small, span, strong, text, textarea)
import Html.Attributes exposing (alt, attribute, checked, class, classList, disabled, draggable, id, placeholder, rows, selected, src, style, tabindex, title, type_, value)
import Html.Events exposing (on, onCheck, onClick, onInput)
import Html.Lazy
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Set exposing (Set)
import Task


port projectsToHost : Encode.Value -> Cmd msg


port projectsFromHost : (Decode.Value -> msg) -> Sub msg


{-| Board metadata the host derives from the vault, which is deliberately not
part of the shared snapshot: image resource paths and support-file counts.
-}
type alias ProjectMeta =
    { id : ProjectId
    , breadcrumb : String
    , activeSubprojects : Int
    , supportFiles : Int
    , imageUrl : String
    , actionIssue : Maybe String
    , blockers : List String
    , created : String

    -- An Active Project whose note has no Desired outcome.
    , missingOutcome : Bool

    -- The one Project an Action would unstick; none when several lack one.
    , issueProjectId : Maybe ProjectId

    -- The Linear issue this Project is, and whether one could be linked on this device.
    , linear : Maybe LinearIssue
    , canLinkLinear : Bool
    }


{-| A Linear issue as last seen. Dragonglass only shows it; nothing here changes with its status.
-}
type alias LinearIssue =
    { identifier : String, url : String, state : String, icon : Maybe LinearIcon, facts : List String }


{-| Linear's symbol for a status: its kind, its color (empty for the kind's usual one) and how full it is in percent.
-}
type alias LinearIcon =
    { kind : String, color : String, part : Int }


type alias DiaryEntry =
    { timestamp : String, body : String }


{-| One of a plan's ideas still to organise, and the plan note it is a box in.
-}
type alias PlanIdea =
    { path : String, text : String }


{-| A later step of a plan, waiting in the plan note of the Project it is for.
-}
type alias PlanStep =
    { projectId : ProjectId, path : String, text : String }


type alias ProjectDetail =
    { projectId : ProjectId
    , purpose : String
    , ideas : List PlanIdea
    , desiredOutcome : String
    , diary : List DiaryEntry
    , material : Support.Material

    -- The later steps of its plans and its sub-projects', in order.
    , steps : List PlanStep
    }


{-| The parts of Project detail, one shown at a time so a large Project does not
become one long scroll: the work itself, and everything that supports it.
-}
type DetailTab
    = OverviewTab
    | SupportTab


type alias SubprojectDropTarget =
    { status : ProjectStatus
    , beforeId : Maybe ProjectId
    }


{-| What a host reply should finish.
-}
type Pending
    = IgnoreReply
    | ReadSupport String
    | AppendDiary
    | OpenNewSupportNote
    | MoveProjects (List ProjectId)
    | AnswerSent String


{-| A drop already shown on the board while the host writes it. `order` is left
alone when only the status changes; `confirmed` means the host has answered, so
the next snapshot is authoritative whether or not it matches.
-}
type alias PendingMove =
    { status : ProjectStatus, order : Maybe Int, confirmed : Bool }


type alias Model =
    { snapshot : Snapshot
    , hostSnapshot : Snapshot
    , pendingMoves : Dict ProjectId PendingMove
    , meta : Dict ProjectId ProjectMeta
    , selectedProjectId : Maybe ProjectId
    , detail : Maybe ProjectDetail
    , search : String
    , issuesOnly : Bool

    -- Lists the Projects without a Desired outcome instead of the board, whose own filters stay as they are.
    , outcomesOnly : Bool
    , showSubprojects : Bool
    , showImages : Bool
    , columnsBy : ProjectColumnsBy
    , sections : ProjectSections
    , visibleColumns : List ProjectStatus
    , columnsOpen : Bool
    , selecting : Bool
    -- More: whether the controls a view's one bar leaves out are shown.
    , controlsOpen : Bool
    , selectedIds : Set ProjectId
    , showCompleted : Bool
    -- The Someday/Maybe, Completed and Cancelled sub-project columns opened, by status key.
    , openSecondary : Set String
    , detailTab : DetailTab
    , expandedColumns : List ProjectStatus
    , tagFilters : Set String
    -- Whether the sub-projects' tags are offered as a filter; they stay while one is on.
    , tagsOpen : Bool
    , outcomeEditing : Bool
    , outcomeDraft : String
    , diaryDraft : String
    , showAllDiary : Bool
    , support : Support.State
    , draggedProject : Maybe ProjectId
    , subprojectDropTarget : Maybe SubprojectDropTarget
    , agent : AgentState
    , agentAnswers : Dict String String
    , requests : Requests Pending
    , error : Maybe String
    , isMac : Bool
    , isPhone : Bool

    -- For the keyboard: the row each list was left on, by the list's key, and the rows to go on to
    -- once a Project moved with a key has left its list.
    , places : Dict String ProjectId
    , refocus : Maybe { moved : ProjectId, to : ProjectStatus, list : String, next : List ProjectId }
    }


{-| Agent runs and their costs, from the host; see `src/agent/agent-service.ts`.
-}
type alias AgentState =
    { available : Bool
    , handoff : Bool
    , creatingImages : List ProjectId
    , runs : List AgentRun
    , costs : Dict ProjectId { own : Float, tree : Float }
    }


type alias AgentRun =
    { id : String
    , projectId : ProjectId
    , createdAt : String
    , status : String
    , statusText : String
    , costUsd : Maybe Float
    , budgetUsd : Float
    , runtime : String
    , harness : String
    , model : String
    , offline : Bool
    , wholeVault : Bool
    , reportPath : String
    , canUpdate : Bool
    , questions : List AgentQuestion
    , activity : List AgentActivity
    , repository : String
    , branch : String
    , pullRequestUrl : String
    , previewUrl : String
    }


{-| One line of what the agent did: "thought", "text" or "tool". Newest first.
-}
type alias AgentActivity =
    { at : String, kind : String, text : String }


type alias AgentQuestion =
    { id : String, question : String, askedAt : String }


emptyAgent : AgentState
emptyAgent =
    { available = False, handoff = False, creatingImages = [], runs = [], costs = Dict.empty }


type Msg
    = GotHost Decode.Value
    | SearchChanged String
    | ToggleIssues Bool
    | ShowMissingOutcomes Bool
    | WriteOutcome ProjectId
    | ToggleColumns
    | ToggleColumn ProjectStatus
    | ToggleControls
    | ToggleSelecting
    | ToggleSelected ProjectId
    | SelectAll
    | ClearSelection
    | ToggleSubprojects Bool
    | ToggleImages Bool
    | SetColumnsBy ProjectColumnsBy
    | SetSections ProjectSections
    | DropOnArea (Maybe String)
    | SelectProject ProjectId
    | BackToBoard
    | ToggleCompleted
    | ToggleSecondary ProjectStatus
    | RowKey ActionId Ui.Key
    | SelectTab DetailTab
    | ToggleColumnExpanded ProjectStatus
    | ToggleTag String
    | ToggleTagsOpen
    | ClearTags
    | BeginOutcome
    | CancelOutcome
    | OutcomeChanged String
    | SaveOutcome
    | DiaryChanged String
    | AgentAnswerChanged String String
    | SendAgentAnswer String String
    | ToggleAllDiary
    | AddDiaryEntry
    | SupportMsg Support.Msg
    | DragStarted ProjectId
    | DragOver
    | DragOverSubproject ProjectStatus (Maybe ProjectId)
    | DragEnded
    | DropProject ProjectStatus
    | DropSubproject ProjectStatus (Maybe ProjectId)
    | ToggleSubprojectDone ProjectId Bool
    | Send Pending Command
    | ProjectKey ProjectId Keys.Key
    | ProjectFocused String ProjectId
    | SearchKey
    | MenuAt ProjectId (Result Browser.Dom.Error Browser.Dom.Element)
    | NoOp


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , subscriptions = \_ -> projectsFromHost GotHost
        , view = view
        }


type alias Flags =
    { snapshot : Snapshot
    , projectMeta : List ProjectMeta
    , initialProjectId : Maybe ProjectId
    , isMac : Bool
    , isPhone : Bool
    }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    case Decode.decodeValue flagsDecoder flags of
        Ok decoded ->
            let
                columns =
                    List.filter (\status -> List.member status ProjectStatus.board) decoded.snapshot.settings.projectBoardColumns

                model =
                    { snapshot = decoded.snapshot
                    , hostSnapshot = decoded.snapshot
                    , pendingMoves = Dict.empty
                    , meta = metaDict decoded.projectMeta
                    , selectedProjectId = decoded.initialProjectId
                    , detail = Nothing
                    , search = ""
                    , issuesOnly = False
                    , outcomesOnly = False
                    , showSubprojects = False
                    , showImages = decoded.snapshot.settings.showProjectBoardImages
                    , columnsBy = decoded.snapshot.settings.projectBoardColumnsBy
                    , sections = decoded.snapshot.settings.projectBoardSections
                    , visibleColumns =
                        if List.isEmpty columns then
                            ProjectStatus.defaultColumns

                        else
                            columns
                    , columnsOpen = False
                    , selecting = False
                    , controlsOpen = False
                    , selectedIds = Set.empty
                    , showCompleted = False
                    , openSecondary = Set.empty
                    , detailTab = OverviewTab
                    , expandedColumns = []
                    , tagFilters = Set.empty
                    , tagsOpen = False
                    , outcomeEditing = False
                    , outcomeDraft = ""
                    , diaryDraft = ""
                    , showAllDiary = False
                    , support = Support.init
                    , draggedProject = Nothing
                    , subprojectDropTarget = Nothing
                    , agent = emptyAgent
                    , agentAnswers = Dict.empty
                    , requests = Host.noRequests
                    , error = Nothing
                    , isMac = decoded.isMac
                    , isPhone = decoded.isPhone
                    , places = Dict.empty
                    , refocus = Nothing
                    }
            in
            case decoded.initialProjectId of
                Just projectId ->
                    send IgnoreReply (Command.LoadProjectDetail projectId) model

                Nothing ->
                    ( model, Cmd.none )

        Err error ->
            ( emptyModel (Decode.errorToString error), Cmd.none )


metaDict : List ProjectMeta -> Dict ProjectId ProjectMeta
metaDict items =
    Dict.fromList (List.map (\item -> ( item.id, item )) items)


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            receiveHost value model

        SearchChanged query ->
            ( { model | search = query }, Cmd.none )

        ToggleIssues enabled ->
            ( { model | issuesOnly = enabled }, Cmd.none )

        ShowMissingOutcomes shown ->
            ( { model | outcomesOnly = shown }, Cmd.none )

        WriteOutcome projectId ->
            -- The Project's page with its outcome open to write; "← Projects" there comes back to the list.
            selectProject projectId model |> Tuple.mapFirst (\next -> { next | outcomeEditing = True, outcomeDraft = "" })

        ToggleColumns ->
            ( { model | columnsOpen = not model.columnsOpen }, Cmd.none )

        ToggleColumn status ->
            let
                next =
                    if List.member status model.visibleColumns then
                        List.filter ((/=) status) model.visibleColumns

                    else
                        List.filter (\candidate -> candidate == status || List.member candidate model.visibleColumns) ProjectStatus.board
            in
            if List.isEmpty next then
                ( model, Cmd.none )

            else
                savePreferences { model | visibleColumns = next }

        ToggleControls ->
            ( { model | controlsOpen = not model.controlsOpen, columnsOpen = False }, Cmd.none )

        ToggleSelecting ->
            -- On a phone picking Projects needs the room More takes; Select itself stays in the bar meanwhile.
            ( { model | selecting = not model.selecting, selectedIds = Set.empty, controlsOpen = False }, Cmd.none )

        ToggleSelected projectId ->
            ( { model | selectedIds = toggleSet projectId model.selectedIds }, Cmd.none )

        SelectAll ->
            ( { model | selectedIds = Set.fromList (List.map .id (visibleProjects model)) }, Cmd.none )

        ClearSelection ->
            ( { model | selectedIds = Set.empty }, Cmd.none )

        ToggleSubprojects visible ->
            ( { model | showSubprojects = visible }, Cmd.none )

        ToggleImages visible ->
            savePreferences { model | showImages = visible }

        SetColumnsBy columnsBy ->
            -- A column is never split by the field it already is.
            savePreferences
                { model
                    | columnsBy = columnsBy
                    , sections =
                        case ( columnsBy, model.sections ) of
                            ( ColumnsByArea, SectionsByArea ) ->
                                SectionsByStatus

                            ( ColumnsByStatus, SectionsByStatus ) ->
                                SectionsByArea

                            ( _, sections ) ->
                                sections
                }

        SetSections sections ->
            savePreferences { model | sections = sections }

        DropOnArea area ->
            case model.draggedProject |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects) of
                Just project ->
                    let
                        dropped =
                            { model | draggedProject = Nothing, subprojectDropTarget = Nothing }
                    in
                    if project.parentProjectId /= Nothing then
                        -- Sub-projects share their top-level Project's area.
                        ( { dropped | error = Just "A sub-project shares its top-level Project's area. Move that Project instead." }, Cmd.none )

                    else if Data.projectArea project == area then
                        ( dropped, Cmd.none )

                    else
                        send IgnoreReply (Command.SetProjectArea project.id (Maybe.withDefault "" area)) dropped

                Nothing ->
                    ( { model | subprojectDropTarget = Nothing }, Cmd.none )

        SelectProject projectId ->
            selectProject projectId model

        BackToBoard ->
            send IgnoreReply
                (Command.SetProjectSelection Nothing)
                { model | selectedProjectId = Nothing, detail = Nothing, controlsOpen = False, outcomeEditing = False, support = Support.init }
                |> focusAlso (Ui.maybeList model.selectedProjectId identity)

        ProjectKey projectId key ->
            case Data.findProject projectId model.snapshot.projects of
                Just project ->
                    projectKey project key model

                Nothing ->
                    ( model, Cmd.none )

        ProjectFocused list projectId ->
            -- The keyboard is somewhere again, so nothing takes it away later.
            ( { model | places = Dict.insert list projectId model.places, refocus = Nothing }, Cmd.none )

        SearchKey ->
            ( model, focusList model )

        MenuAt projectId found ->
            case ( found, Data.findProject projectId model.snapshot.projects ) of
                ( Ok { element }, Just project ) ->
                    send IgnoreReply (projectMenu (element.x + element.width - 40) (element.y + element.height) model project) model

                _ ->
                    ( model, Cmd.none )

        ToggleCompleted ->
            ( { model | showCompleted = not model.showCompleted }, Cmd.none )

        RowKey actionId key ->
            case ( key, Data.findAction actionId model.snapshot.actions ) of
                ( Ui.Character "f", Just action ) ->
                    send IgnoreReply (Command.SetActionFocus actionId (not action.focus)) model

                ( Ui.Enter, Just _ ) ->
                    send IgnoreReply (Command.EditActionModal actionId) model

                _ ->
                    ( model, Cmd.none )

        ToggleSecondary status ->
            let
                key =
                    ProjectStatus.key status
            in
            ( { model
                | openSecondary =
                    if Set.member key model.openSecondary then
                        Set.remove key model.openSecondary

                    else
                        Set.insert key model.openSecondary
              }
            , Cmd.none
            )

        SelectTab tab ->
            ( { model | detailTab = tab }, Cmd.none )

        ToggleColumnExpanded status ->
            ( { model
                | expandedColumns =
                    if List.member status model.expandedColumns then
                        List.filter ((/=) status) model.expandedColumns

                    else
                        status :: model.expandedColumns
              }
            , Cmd.none
            )

        ToggleTagsOpen ->
            -- Closing takes the filter off, so nothing stays hidden without saying so.
            ( { model | tagsOpen = not model.tagsOpen, tagFilters = Set.empty }, Cmd.none )

        ToggleTag tag ->
            ( { model | tagFilters = toggleSet tag model.tagFilters }, Cmd.none )

        ClearTags ->
            ( { model | tagFilters = Set.empty }, Cmd.none )

        BeginOutcome ->
            ( { model | outcomeEditing = True, outcomeDraft = Maybe.map .desiredOutcome model.detail |> Maybe.withDefault "" }, Cmd.none )

        CancelOutcome ->
            ( { model | outcomeEditing = False }, Cmd.none )

        OutcomeChanged body ->
            ( { model | outcomeDraft = body }, Cmd.none )

        SaveOutcome ->
            withSelected model
                (\projectId ->
                    let
                        outcome =
                            String.trim model.outcomeDraft
                    in
                    send IgnoreReply
                        (Command.SetDesiredOutcome projectId outcome)
                        { model
                            | detail = Maybe.map (\detail -> { detail | desiredOutcome = outcome }) model.detail
                            , outcomeEditing = False
                        }
                )

        DiaryChanged body ->
            ( { model | diaryDraft = body }, Cmd.none )

        AgentAnswerChanged key answer ->
            ( { model | agentAnswers = Dict.insert key answer model.agentAnswers }, Cmd.none )

        SendAgentAnswer runId questionId ->
            let
                key =
                    answerKey runId questionId

                answer =
                    Dict.get key model.agentAnswers |> Maybe.withDefault "" |> String.trim
            in
            if String.isEmpty answer then
                ( model, Cmd.none )

            else
                send (AnswerSent key) (Command.AnswerAgentQuestion runId questionId answer) model

        ToggleAllDiary ->
            ( { model | showAllDiary = not model.showAllDiary }, Cmd.none )

        AddDiaryEntry ->
            withSelected model
                (\projectId ->
                    if String.isEmpty (String.trim model.diaryDraft) then
                        ( model, Cmd.none )

                    else
                        send AppendDiary (Command.AddDiaryEntry projectId (String.trim model.diaryDraft)) model
                )

        SupportMsg supportMsg ->
            let
                ( support, request ) =
                    Support.update supportMsg model.support

                next =
                    { model | support = support }
            in
            case request of
                Just ask ->
                    withSelected next (\projectId -> supportRequest projectId ask next)

                Nothing ->
                    ( next, Cmd.none )

        DragStarted projectId ->
            ( { model | draggedProject = Just projectId, subprojectDropTarget = Nothing }, Cmd.none )

        -- `dragover` repeats every few milliseconds while a card is held, even standing still.
        -- Handing back the same model lets the lazy `view` skip redrawing the page for it.
        DragOver ->
            dropTarget Nothing model

        DragOverSubproject status beforeId ->
            dropTarget (Just { status = status, beforeId = beforeId }) model

        DragEnded ->
            ( { model | draggedProject = Nothing, subprojectDropTarget = Nothing }, Cmd.none )

        DropProject status ->
            case model.draggedProject of
                Just projectId ->
                    let
                        dropped =
                            { model | draggedProject = Nothing, subprojectDropTarget = Nothing }
                    in
                    if isTopLevel model projectId then
                        -- Joining a column at the end gives the Project a rank there.
                        moveProject projectId status Nothing dropped

                    else
                        showMove (Dict.singleton projectId { status = status, order = Nothing, confirmed = False })
                            (Command.SetProjectStatus projectId status)
                            dropped

                Nothing ->
                    ( { model | subprojectDropTarget = Nothing }, Cmd.none )

        DropSubproject status beforeId ->
            case model.draggedProject of
                Just projectId ->
                    moveProject projectId status beforeId { model | draggedProject = Nothing, subprojectDropTarget = Nothing }

                Nothing ->
                    ( { model | subprojectDropTarget = Nothing }, Cmd.none )

        -- Ticked, the sub-project is completed; unticked again, it reopens as Active.
        ToggleSubprojectDone projectId done ->
            moveProject projectId
                (if done then
                    ProjectStatus.Completed

                 else
                    ProjectStatus.Active
                )
                Nothing
                model

        Send pending command ->
            send pending command model

        NoOp ->
            ( model, Cmd.none )


dropTarget : Maybe SubprojectDropTarget -> Model -> ( Model, Cmd Msg )
dropTarget target model =
    if model.subprojectDropTarget == target then
        ( model, Cmd.none )

    else
        ( { model | subprojectDropTarget = target }, Cmd.none )


{-| Moves a Project within its siblings, showing the result before the host writes it.
-}
moveProject : ProjectId -> ProjectStatus -> Maybe ProjectId -> Model -> ( Model, Cmd Msg )
moveProject projectId status beforeId model =
    showMove (placementsAfterMove model projectId status beforeId) (Command.MoveSubproject projectId status beforeId) model


{-| Shows the moves at once and sends the command that writes them. Completing or
cancelling a Project may still ask for confirmation or be refused, so that move waits
for the vault instead.
-}
showMove : Dict ProjectId PendingMove -> Command -> Model -> ( Model, Cmd Msg )
showMove moves command model =
    if Dict.isEmpty moves || List.any (\move -> List.member move.status [ ProjectStatus.Completed, ProjectStatus.Cancelled ]) (Dict.values moves) then
        send IgnoreReply command model

    else
        let
            pendingMoves =
                Dict.union moves model.pendingMoves
        in
        send (MoveProjects (Dict.keys moves))
            command
            { model | pendingMoves = pendingMoves, snapshot = withPendingMoves pendingMoves model.hostSnapshot }


{-| The placements the host will write for a move, worked out the same way as
`projectPlacementsAfterMove` in `src/domain/project-board.ts`, so the snapshot
that confirms the move can be recognised.
-}
placementsAfterMove : Model -> ProjectId -> ProjectStatus -> Maybe ProjectId -> Dict ProjectId PendingMove
placementsAfterMove model projectId status beforeId =
    case Data.findProject projectId model.snapshot.projects of
        Nothing ->
            Dict.empty

        Just moving ->
            if beforeId == Just projectId && moving.status == status then
                Dict.empty

            else
                let
                    column =
                        model.snapshot.projects
                            |> List.filter
                                (\project ->
                                    project.parentProjectId == moving.parentProjectId
                                        && project.status == status
                                        && project.id /= projectId
                                )
                            |> List.sortWith compareProjectPriority

                    ( before, after ) =
                        case beforeId |> Maybe.andThen (\id -> indexOf id column) of
                            Just index ->
                                ( List.take index column, List.drop index column )

                            Nothing ->
                                ( column, [] )

                    ordered =
                        before ++ moving :: after
                in
                ordered
                    |> List.map
                        (\project ->
                            ( project.id
                            , if project.id == projectId then
                                -- The moved Project always takes a fresh rank.
                                Nothing

                              else
                                project.order
                            )
                        )
                    |> Ranking.ranksForOrder
                    |> Dict.map (\_ order -> { status = status, order = Just order, confirmed = False })


{-| `compareProjectPriority` from the host: rank, then title, then id.
-}
compareProjectPriority : Project -> Project -> Order
compareProjectPriority left right =
    case ( left.order, right.order ) of
        ( Just leftOrder, Just rightOrder ) ->
            compare ( leftOrder, left.title, left.id ) ( rightOrder, right.title, right.id )

        ( Just _, Nothing ) ->
            LT

        ( Nothing, Just _ ) ->
            GT

        ( Nothing, Nothing ) ->
            compare ( left.title, left.id ) ( right.title, right.id )


withPendingMoves : Dict ProjectId PendingMove -> Snapshot -> Snapshot
withPendingMoves moves snapshot =
    if Dict.isEmpty moves then
        snapshot

    else
        { snapshot
            | projects =
                List.map
                    (\project ->
                        case Dict.get project.id moves of
                            Just move ->
                                { project
                                    | status = move.status
                                    , order =
                                        if move.order == Nothing then
                                            project.order

                                        else
                                            move.order
                                }

                            Nothing ->
                                project
                    )
                    snapshot.projects
        }


{-| Whether the vault now holds what a pending move showed. A Project that has
gone leaves nothing to wait for.
-}
moveLanded : ProjectId -> PendingMove -> Snapshot -> Bool
moveLanded projectId move snapshot =
    case Data.findProject projectId snapshot.projects of
        Just project ->
            project.status == move.status && (move.order == Nothing || project.order == move.order)

        Nothing ->
            True


withSelected : Model -> (ProjectId -> ( Model, Cmd Msg )) -> ( Model, Cmd Msg )
withSelected model run =
    case model.selectedProjectId of
        Just projectId ->
            run projectId

        Nothing ->
            ( model, Cmd.none )


selectProject : ProjectId -> Model -> ( Model, Cmd Msg )
selectProject projectId model =
    let
        next =
            { model
                | selectedProjectId = Just projectId
                , controlsOpen = False
                , detail = Nothing
                , showCompleted = False
                , openSecondary = Set.empty
                , detailTab = OverviewTab
                , showAllDiary = False
                , tagFilters = Set.empty
                , tagsOpen = False
                , outcomeEditing = False
                , support = Support.init
            }

        ( afterSelection, selectionCmd ) =
            send IgnoreReply (Command.SetProjectSelection (Just projectId)) next

        ( loaded, detailCmd ) =
            send IgnoreReply (Command.LoadProjectDetail projectId) afterSelection
    in
    ( loaded, Cmd.batch [ selectionCmd, detailCmd ] )


{-| What the Support tab asks of the host, for the Project shown.
-}
supportRequest : ProjectId -> Support.Request -> Model -> ( Model, Cmd Msg )
supportRequest projectId request model =
    case request of
        Support.OpenFile path ->
            send IgnoreReply (Command.OpenFile path) model

        Support.OpenChat path ->
            send IgnoreReply (Command.ShowChat path) model

        Support.OpenUrl url ->
            send IgnoreReply (Command.OpenLink url) model

        Support.ReadNote path ->
            send (ReadSupport path) (Command.ReadSupportNote projectId path) model

        Support.SaveNote path body ->
            send IgnoreReply (Command.UpdateSupportNote projectId path body) model

        Support.CreateNoteNamed title ->
            send OpenNewSupportNote (Command.CreateSupportNote projectId title) model

        Support.CreateGroup ->
            send IgnoreReply (Command.CreateSupportGroup projectId) model

        Support.ShowItemMenu itemId x y ->
            send IgnoreReply (Command.ShowSupportMenu projectId itemId x y) model

        Support.ShowGroupMenu group x y ->
            send IgnoreReply (Command.ShowSupportGroupMenu projectId group x y) model

        Support.MoveItem itemId group beforeId ->
            send IgnoreReply (Command.MoveSupportItem projectId itemId group beforeId) model

        Support.MoveGroup group before ->
            send IgnoreReply (Command.MoveSupportGroup projectId group before) model

        Support.RememberSort sort ->
            send IgnoreReply (Command.SetSupportSort sort) model

        Support.LinkFile ->
            send IgnoreReply (Command.LinkProjectFile projectId) model

        Support.AddLinkTo url title ->
            send IgnoreReply (Command.AddProjectLink projectId url title) model


send : Pending -> Command -> Model -> ( Model, Cmd Msg )
send pending command model =
    let
        ( requestId, requests ) =
            Host.issue pending model.requests
    in
    ( { model | requests = requests }, projectsToHost (Host.envelope requestId (Command.encode command)) )


savePreferences : Model -> ( Model, Cmd Msg )
savePreferences model =
    send IgnoreReply
        (Command.SaveProjectPreferences
            { columns = model.visibleColumns, showImages = model.showImages, columnsBy = model.columnsBy, sections = model.sections }
        )
        model



-- HOST EVENTS


type HostEvent
    = SnapshotEvent Snapshot
    | ProjectMetaEvent (List ProjectMeta)
    | ProjectDetailEvent ProjectDetail
    | ShowProjectEvent (Maybe ProjectId)
    | ShowIssuesEvent
    | FocusListEvent
    | ShowMissingOutcomesEvent
    | AgentEvent AgentState
    | Replied Host.Outcome


receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    case Decode.decodeValue hostEventDecoder value of
        Err _ ->
            ( model, Cmd.none )

        Ok (SnapshotEvent hostSnapshot) ->
            let
                pendingMoves =
                    Dict.filter (\projectId move -> not move.confirmed && not (moveLanded projectId move hostSnapshot)) model.pendingMoves

                snapshot =
                    withPendingMoves pendingMoves hostSnapshot

                ids =
                    Set.fromList (List.map .id snapshot.projects)

                next =
                    { model
                        | snapshot = snapshot
                        , hostSnapshot = hostSnapshot
                        , pendingMoves = pendingMoves
                        , selectedIds = Set.intersect ids model.selectedIds
                    }
            in
            case next.selectedProjectId of
                Just projectId ->
                    if Set.member projectId ids then
                        send IgnoreReply (Command.LoadProjectDetail projectId) next

                    else
                        ( { next | selectedProjectId = Nothing, detail = Nothing }, Cmd.none )

                Nothing ->
                    refocus next

        Ok FocusListEvent ->
            ( model, focusList model )

        Ok (ProjectMetaEvent items) ->
            ( { model | meta = metaDict items }, Cmd.none )

        Ok (AgentEvent agent) ->
            ( { model | agent = agent }, Cmd.none )

        Ok (ProjectDetailEvent detail) ->
            if model.selectedProjectId == Just detail.projectId then
                ( { model
                    | detail = Just detail
                    , support =
                        case model.detail of
                            Just before ->
                                Support.follow before.material detail.material model.support

                            Nothing ->
                                model.support
                    , outcomeDraft =
                        -- The detail comes again with every change to the vault, which must not undo what is being written.
                        if model.outcomeEditing && model.detail /= Nothing then
                            model.outcomeDraft

                        else
                            detail.desiredOutcome
                  }
                , Cmd.none
                )

            else
                ( model, Cmd.none )

        Ok ShowIssuesEvent ->
            ( { model | selectedProjectId = Nothing, detail = Nothing, issuesOnly = True, outcomesOnly = False }, Cmd.none )

        Ok ShowMissingOutcomesEvent ->
            ( { model | selectedProjectId = Nothing, detail = Nothing, controlsOpen = False, outcomeEditing = False, outcomesOnly = True }, Cmd.none )

        Ok (ShowProjectEvent maybeId) ->
            case maybeId of
                Just projectId ->
                    selectProject projectId model

                Nothing ->
                    ( { model | selectedProjectId = Nothing, detail = Nothing }, Cmd.none )

        Ok (Replied outcome) ->
            let
                ( pending, requests ) =
                    Host.resolve outcome.requestId model.requests
            in
            case ( outcome.result, pending ) of
                ( Err message, Just (MoveProjects projectIds) ) ->
                    -- The write failed, so the cards go back to where the vault still has them.
                    let
                        pendingMoves =
                            List.foldl Dict.remove model.pendingMoves projectIds
                    in
                    ( { model
                        | requests = requests
                        , error = Just message
                        , pendingMoves = pendingMoves
                        , snapshot = withPendingMoves pendingMoves model.hostSnapshot
                      }
                    , Cmd.none
                    )

                ( Err message, _ ) ->
                    ( { model | requests = requests, error = Just message }, Cmd.none )

                ( Ok resultValue, _ ) ->
                    finish (Maybe.withDefault IgnoreReply pending) resultValue { model | requests = requests, error = Nothing }


finish : Pending -> Decode.Value -> Model -> ( Model, Cmd Msg )
finish pending resultValue model =
    case pending of
        ReadSupport path ->
            case Decode.decodeValue Decode.string resultValue of
                Ok body ->
                    ( { model | support = Support.gotNoteBody path body model.support }, Cmd.none )

                Err _ ->
                    ( model, Cmd.none )

        AnswerSent key ->
            ( { model | agentAnswers = Dict.remove key model.agentAnswers }, Cmd.none )

        AppendDiary ->
            case Decode.decodeValue diaryDecoder resultValue of
                Ok entry ->
                    ( { model
                        | detail = Maybe.map (\detail -> { detail | diary = entry :: detail.diary }) model.detail
                        , diaryDraft = ""
                      }
                    , Cmd.none
                    )

                Err _ ->
                    ( model, Cmd.none )

        OpenNewSupportNote ->
            case Decode.decodeValue Decode.string resultValue of
                Ok path ->
                    let
                        ( support, request ) =
                            Support.noteCreated path model.support
                    in
                    withSelected { model | support = support } (\projectId -> supportRequest projectId request { model | support = support })

                Err _ ->
                    ( model, Cmd.none )

        MoveProjects projectIds ->
            -- Written. The snapshot that follows is the truth, even if it differs from what was shown.
            ( { model
                | pendingMoves =
                    List.foldl (\projectId moves -> Dict.update projectId (Maybe.map (\move -> { move | confirmed = True })) moves)
                        model.pendingMoves
                        projectIds
              }
            , Cmd.none
            )

        IgnoreReply ->
            ( model, Cmd.none )



-- KEYBOARD


projectRowId : ProjectId -> String
projectRowId projectId =
    "dg-project-" ++ projectId


searchId : String
searchId =
    "dg-project-search"


projectKey : Project -> Keys.Key -> Model -> ( Model, Cmd Msg )
projectKey project key model =
    let
        toggled =
            ( { model | selectedIds = toggleSet project.id model.selectedIds }, Cmd.none )
    in
    case key of
        Keys.ArrowLeft ->
            ( model, focusBeside -1 project.id model )

        Keys.ArrowRight ->
            ( model, focusBeside 1 project.id model )

        Keys.Plain Ui.ArrowDown ->
            ( model, focusRows (boardLists model |> List.concatMap .ids |> Keys.dropUntil project.id) )

        Keys.Plain Ui.ArrowUp ->
            ( model, focusRows (boardLists model |> List.concatMap .ids |> List.reverse |> Keys.dropUntil project.id) )

        Keys.Plain Ui.Enter ->
            if model.selecting then
                toggled

            else
                selectProject project.id model

        Keys.Plain (Ui.Character " ") ->
            if model.selecting then
                toggled

            else
                ( model, Cmd.none )

        Keys.Plain (Ui.Character "/") ->
            ( model, Browser.Dom.focus searchId |> Task.attempt (\_ -> NoOp) )

        Keys.Plain (Ui.Character "n") ->
            send IgnoreReply (Command.NewActionModal (Just project.id)) model

        Keys.Plain (Ui.Character "s") ->
            send IgnoreReply (Command.OpenSitting project.id) model

        Keys.Plain (Ui.Character "f") ->
            -- Those in focus come first: the keyboard follows the Project there.
            if project.status == ProjectStatus.Active then
                send IgnoreReply
                    (Command.SetProjectFocus project.id (not project.focus))
                    { model | refocus = Just { moved = project.id, to = ProjectStatus.Active, list = listOf project model |> Maybe.map .key |> Maybe.withDefault "", next = [ project.id ] } }

            else
                ( model, Cmd.none )

        Keys.Plain (Ui.Character "a") ->
            moveWithKey project ProjectStatus.Active model

        Keys.Plain (Ui.Character "b") ->
            moveWithKey project ProjectStatus.Backlog model

        Keys.Plain (Ui.Character "m") ->
            ( model, Browser.Dom.getElement (projectRowId project.id) |> Task.attempt (MenuAt project.id) )

        Keys.Plain _ ->
            ( model, Cmd.none )


{-| The Project leaves its list, so the keyboard goes on to the next row there (the previous one at
the end) once the vault says it has moved: a question may come first.
-}
moveWithKey : Project -> ProjectStatus -> Model -> ( Model, Cmd Msg )
moveWithKey project status model =
    if project.status == status then
        ( model, Cmd.none )

    else
        let
            ids =
                listOf project model |> Maybe.map .ids |> Maybe.withDefault []
        in
        send IgnoreReply
            (Command.SetProjectStatus project.id status)
            { model
                | refocus =
                    Just
                        { moved = project.id
                        , to = status
                        , list = listOf project model |> Maybe.map .key |> Maybe.withDefault ""
                        , next = Keys.dropUntil project.id ids ++ Keys.dropUntil project.id (List.reverse ids) ++ [ project.id ]
                        }
            }


{-| The list a Project's row is in.
-}
listOf : Project -> Model -> Maybe { key : String, ids : List ProjectId }
listOf project model =
    boardLists model |> List.filter (.ids >> List.member project.id) |> List.head


refocus : Model -> ( Model, Cmd Msg )
refocus model =
    case model.refocus of
        Just { moved, to, list, next } ->
            if (Data.findProject moved model.snapshot.projects |> Maybe.map .status) == Just to then
                -- The row now focused may be the same element drawn for another Project, which says nothing of a new focus.
                ( { model | refocus = Nothing, places = List.head next |> Maybe.map (\projectId -> Dict.insert list projectId model.places) |> Maybe.withDefault model.places }
                , focusRows next
                )

            else
                ( model, Cmd.none )

        Nothing ->
            ( model, Cmd.none )


{-| The lists on screen, in the order the keyboard walks them; a folded one has nothing to walk.
-}
boardLists : Model -> List { key : String, ids : List ProjectId }
boardLists model =
    let
        list key sections =
            { key = key, ids = List.concatMap (Tuple.second >> List.map .id) sections }
    in
    case model.columnsBy of
        ColumnsByStatus ->
            ProjectStatus.board
                |> List.filter (\status -> List.member status model.visibleColumns && not (isFolded model status))
                |> List.map (\status -> list (ProjectStatus.key status) (statusSections model status))

        ColumnsByArea ->
            areaColumns model
                |> List.map (\( area, projects ) -> list (Maybe.withDefault "" area) (areaSections model projects))


focusRows : List ProjectId -> Cmd Msg
focusRows ids =
    ids |> List.map projectRowId |> Keys.focusShown |> Task.attempt (\_ -> NoOp)


focusAlso : List ProjectId -> ( Model, Cmd Msg ) -> ( Model, Cmd Msg )
focusAlso ids =
    Tuple.mapSecond (\command -> Cmd.batch [ command, focusRows ids ])


focusList : Model -> Cmd Msg
focusList model =
    focusRows (boardLists model |> List.concatMap .ids)


{-| Left and right go to the nearest list with Projects, to the row it was left on. Everything
beside the Active list is one step to its right.
-}
focusBeside : Int -> ProjectId -> Model -> Cmd Msg
focusBeside offset projectId model =
    let
        lists =
            boardLists model

        ordered =
            if offset > 0 then
                lists

            else
                List.reverse lists

        active =
            ProjectStatus.key ProjectStatus.Active

        inActive =
            List.any (\list -> list.key == active && List.member projectId list.ids) lists

        reachable =
            if isWorkFirst model then
                List.filter (\list -> (list.key == active) == (offset < 0) && inActive == (offset > 0)) lists

            else
                ordered |> dropThrough (.ids >> List.member projectId)

        place list =
            case Dict.get list.key model.places of
                Just left ->
                    if List.member left list.ids then
                        left :: list.ids

                    else
                        list.ids

                Nothing ->
                    list.ids
    in
    focusRows (List.concatMap place reachable)


{-| What comes after the first value that passes.
-}
dropThrough : (a -> Bool) -> List a -> List a
dropThrough passes values =
    case values of
        [] ->
            []

        first :: rest ->
            if passes first then
                rest

            else
                dropThrough passes rest



-- VIEW


{-| Lazy, so an update that hands back the same model (see `dropTarget`) draws nothing.
-}
view : Model -> Html Msg
view model =
    Html.Lazy.lazy viewPage model


viewPage : Model -> Html Msg
viewPage model =
    case ( model.error, model.selectedProjectId ) of
        ( Just message, Just _ ) ->
            div [ class "dg-view dg-projects-view" ] [ viewError message, viewBody model ]

        _ ->
            -- The board shows an error itself: wrapped in another element it would be drawn anew, and the keyboard
            -- would lose the row it was on.
            viewBody model


viewError : String -> Html Msg
viewError message =
    div [ class "dg-panel dg-error" ] [ text message ]


viewBody : Model -> Html Msg
viewBody model =
    case model.selectedProjectId |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects) of
        Just project ->
            viewDetail model project

        Nothing ->
            if model.outcomesOnly then
                viewMissingOutcomes model

            else
                viewBoard model


{-| In place of the board: every Active Project, sub-projects too, whose note has no Desired outcome.
-}
viewMissingOutcomes : Model -> Html Msg
viewMissingOutcomes model =
    let
        projects =
            model.snapshot.projects
                |> List.filter (\project -> (projectMeta project.id model).missingOutcome)
                |> List.sortBy (\project -> String.toLower (projectMeta project.id model).breadcrumb)

        -- The board's card, but neither dragged nor selected here.
        card project =
            article [ class "dg-card dg-project-card", attribute "role" "listitem" ]
                (viewProjectCardContent { model | selecting = False } project
                    ++ [ div [ class "dg-fill-in" ]
                            [ button [ class "dg-fill-in-choice", onClick (WriteOutcome project.id) ]
                                (Ui.srOnly (project.title ++ ": ") :: [ text "Write outcome" ])
                            ]
                       ]
                )
    in
    div [ class "dg-view dg-projects-view is-missing-details" ]
        [ Ui.maybeView model.error viewError
        , div [ class "dg-toolbar dg-one-bar" ]
            [ button [ onClick (ShowMissingOutcomes False) ] [ text "← Back to my view" ] ]
        , div [ class "dg-board dg-project-board is-single-column" ]
            [ section [ class "dg-column dg-project-column", attribute "aria-labelledby" "dg-missing-heading" ]
                [ header [ class "dg-column-header" ]
                    [ span [ id "dg-missing-heading" ]
                        [ text (Ui.plural (List.length projects) "Active Project" ++ " without a desired outcome") ]
                    ]
                , if List.isEmpty projects then
                    Ui.emptyState Ui.Calm "Nothing left to fill in" "Every Active Project says what will be true when it is complete."

                  else
                    div [ class "dg-card-list", attribute "role" "list" ] (List.map card projects)
                ]
            ]
        ]


viewBoard : Model -> Html Msg
viewBoard model =
    div [ classList [ ( "dg-view dg-projects-view", True ), ( "is-controls-open", model.controlsOpen ) ] ]
        [ Ui.maybeView model.error viewError
        , div [ class "dg-toolbar dg-one-bar dg-project-toolbar" ]
            [ input [ type_ "search", id searchId, placeholder "Search Projects", value model.search, onInput SearchChanged, Keys.onSearchKey SearchKey ] []
            , Ui.moreToggle
                { open = model.controlsOpen
                , active =
                    -- On the desktop the bar has its own switch for these.
                    if model.issuesOnly && model.isPhone then
                        1

                    else
                        0
                }
                ToggleControls
            , issuesButton model
            , button
                [ classList [ ( "is-active", model.selecting ) ]
                , attribute "aria-pressed" (Ui.boolAttribute model.selecting)
                , onClick ToggleSelecting
                ]
                [ text "Select" ]
            , if model.isPhone then
                somedayReviewButton model

              else
                text ""
            , button [ class "dg-bar-end", onClick (Send IgnoreReply (Command.NewActionModal Nothing)) ] [ text "New Action" ]
            , button [ class "mod-cta dg-bar-new", onClick (Send IgnoreReply (Command.NewProjectModal Nothing ProjectStatus.Active)) ] [ text "New Project" ]
            , div [ class "dg-more-controls" ]
                [ if model.isPhone then
                    label [ class "dg-toolbar-toggle" ]
                        [ input [ type_ "checkbox", checked model.issuesOnly, onCheck ToggleIssues ] [], span [] [ text "Issues only" ] ]

                  else if isWorkFirst model && List.member ProjectStatus.Someday model.visibleColumns then
                    -- Beside the Active list the Someday/Maybe line has it.
                    text ""

                  else
                    somedayReviewButton model
                , button [ onClick (ShowMissingOutcomes True) ] [ text "Missing outcomes" ]
                , Ui.labelled "Columns"
                    (select [ tabindex 0, onInput (\raw -> SetColumnsBy (if raw == "area" then ColumnsByArea else ColumnsByStatus)) ]
                        [ option [ value "status", selected (model.columnsBy == ColumnsByStatus) ] [ text "Columns: Status" ]
                        , option [ value "area", selected (model.columnsBy == ColumnsByArea) ] [ text "Columns: Area" ]
                        ]
                    )
                , Ui.labelled "Sections"
                    (select
                        [ tabindex 0
                        , onInput
                            (\raw ->
                                SetSections
                                    (case raw of
                                        "area" ->
                                            SectionsByArea

                                        "status" ->
                                            SectionsByStatus

                                        _ ->
                                            NoSections
                                    )
                            )
                        ]
                        (option [ value "none", selected (model.sections == NoSections) ] [ text "Sections: None" ]
                            :: (case model.columnsBy of
                                    ColumnsByStatus ->
                                        [ option [ value "area", selected (model.sections == SectionsByArea) ] [ text "Sections: Area" ] ]

                                    ColumnsByArea ->
                                        [ option [ value "status", selected (model.sections == SectionsByStatus) ] [ text "Sections: Status" ] ]
                               )
                        )
                    )
                , -- With area columns the statuses become a filter, so the picker says so.
                  button [ classList [ ( "is-active", model.columnsOpen ) ], onClick ToggleColumns ]
                    [ text
                        (case model.columnsBy of
                            ColumnsByStatus ->
                                "Show columns"

                            ColumnsByArea ->
                                "Show statuses"
                        )
                    ]
                , label [ class "dg-toolbar-toggle" ]
                    [ input [ type_ "checkbox", checked model.showImages, onCheck ToggleImages ] [], span [] [ text "Images" ] ]
                , label [ class "dg-toolbar-toggle" ]
                    [ input [ type_ "checkbox", checked model.showSubprojects, onCheck ToggleSubprojects ] [], span [] [ text "Sub-projects" ] ]
                ]
            ]
        , Ui.issuesView (\path -> Send IgnoreReply (Command.OpenFile path)) model.snapshot.issues
        , if model.columnsOpen then
            viewColumnPicker model

          else
            text ""
        , if model.selecting then
            viewBatchBar model

          else
            text ""
        , div [ classList [ ( "dg-board dg-project-board", True ), ( "is-work-first", isWorkFirst model ) ], attribute "role" "list" ]
            (case model.columnsBy of
                ColumnsByStatus ->
                    if isWorkFirst model then
                        viewWorkFirst model

                    else
                        ProjectStatus.board
                            |> List.filter (\status -> List.member status model.visibleColumns)
                            |> List.map
                                (\status ->
                                    if isFolded model status then
                                        viewCollapsedColumn model status

                                    else
                                        viewProjectColumn model status
                                )

                ColumnsByArea ->
                    viewAreaColumns model
            )
        , if isWorkFirst model then
            text ""

          else
            keyLegend
        , -- Within the thumb's reach; shown only on a phone, whose bar has no room for New Project.
          button [ class "mod-cta dg-fab", onClick (Send IgnoreReply (Command.NewProjectModal Nothing ProjectStatus.Active)) ]
            (Ui.iconLabel "+" "New Project")
        ]


{-| One column per area, holding the Projects of the statuses shown. Dropping a
top-level Project on another column moves it to that area; sub-projects share
their top-level Project's area and stay put.
-}
viewAreaColumns : Model -> List (Html Msg)
viewAreaColumns model =
    let
        columns =
            areaColumns model
    in
    if List.isEmpty columns then
        [ Ui.emptyState Ui.Seedling "No Projects in the statuses shown" "Show more statuses, or start a new Project." ]

    else
        List.map (viewAreaColumn model) columns


areaColumns : Model -> List ( Maybe String, List Project )
areaColumns model =
    visibleProjects model
        |> List.sortWith (\left right -> compare (statusRank left.status) (statusRank right.status) |> thenCompare (Hierarchy.compareByOrder left right))
        |> byArea model.snapshot.projects


{-| An area's Projects under the headings they stand below, in the order they are shown.
-}
areaSections : Model -> List Project -> List ( Maybe String, List Project )
areaSections model projects =
    if model.sections == SectionsByStatus then
        ProjectStatus.board
            |> List.map (\status -> ( Just (ProjectStatus.label status), List.filter (\project -> project.status == status) projects ))
            |> List.filter (Tuple.second >> List.isEmpty >> not)

    else
        [ ( Nothing, projects ) ]


viewAreaColumn : Model -> ( Maybe String, List Project ) -> Html Msg
viewAreaColumn model ( area, projects ) =
    let
        issues =
            issueCount model projects
    in
    section
        [ class "dg-column dg-project-column"
        , attribute "data-column" (Maybe.withDefault "" area)
        , dragOver
        , on "drop" (Decode.succeed (DropOnArea area))
        ]
        [ header [ class "dg-column-header" ]
            [ span [] [ text (Maybe.withDefault "No area" area) ]
            , span [ class "dg-project-column-counts" ]
                (text (Ui.plural (List.length projects) "Project")
                    :: (if issues > 0 then
                            [ span [ class "dg-project-column-health" ] [ text (Ui.plural issues "issue") ] ]

                        else
                            []
                       )
                )
            ]
        , div [ class "dg-card-list" ]
            (List.concatMap (viewSection model (Maybe.withDefault "" area)) (areaSections model projects)
            )
        ]


statusRank : ProjectStatus -> Int
statusRank status =
    ProjectStatus.board
        |> List.indexedMap Tuple.pair
        |> List.filter (\( _, candidate ) -> candidate == status)
        |> List.head
        |> Maybe.map Tuple.first
        |> Maybe.withDefault 99


thenCompare : Order -> Order -> Order
thenCompare next first =
    if first == EQ then
        next

    else
        first


viewColumnPicker : Model -> Html Msg
viewColumnPicker model =
    div [ class "dg-panel dg-column-picker" ]
        (List.map
            (\status ->
                let
                    isChecked =
                        List.member status model.visibleColumns
                in
                label []
                    [ input
                        [ type_ "checkbox"
                        , checked isChecked
                        , disabled (isChecked && List.length model.visibleColumns == 1)
                        , onCheck (\_ -> ToggleColumn status)
                        ]
                        []
                    , text (ProjectStatus.label status)
                    ]
            )
            ProjectStatus.board
        )


viewBatchBar : Model -> Html Msg
viewBatchBar model =
    let
        ids =
            Set.toList model.selectedIds

        none =
            List.isEmpty ids
    in
    div [ class "dg-panel dg-batch-bar", attribute "role" "toolbar" ]
        [ span [ class "dg-batch-count" ] [ strong [] [ text (String.fromInt (List.length ids)) ], text " selected" ]
        , button [ disabled none, onClick (Send IgnoreReply (Command.BatchProjectTagsModal ids)) ] [ text "Add tag…" ]
        , button [ disabled none, onClick (Send IgnoreReply (Command.BatchProjectParentModal ids)) ] [ text "Set parent…" ]
        , button [ class "dg-batch-delete", disabled none, onClick (Send IgnoreReply (Command.TrashProjects ids)) ] [ text "Delete…" ]
        , span [ class "dg-batch-spacer" ] []
        , button [ onClick SelectAll ] [ text "Select all shown" ]
        , button [ disabled none, onClick ClearSelection ] [ text "Clear" ]
        ]


{-| Someday/Maybe and Completed hold no committed work, so the board keeps them
out of the way until asked.
-}
isSecondaryColumn : ProjectStatus -> Bool
isSecondaryColumn status =
    List.member status [ ProjectStatus.Someday, ProjectStatus.Completed, ProjectStatus.Cancelled ]


viewCollapsedColumn : Model -> ProjectStatus -> Html Msg
viewCollapsedColumn model status =
    let
        count =
            List.length (projectsIn model status)
    in
    section
        [ class "dg-column dg-project-column is-collapsed"
        , attribute "data-column" (ProjectStatus.key status)
        , dragOver
        , on "drop" (Decode.succeed (DropProject status))
        ]
        [ button
            [ class "dg-project-column-expand dg-flat-button"
            , attribute "aria-expanded" "false"
            , onClick (ToggleColumnExpanded status)
            ]
            [ span [] [ text (disclosure False) ]
            , span [ class "dg-project-column-expand-label" ] [ text (ProjectStatus.label status) ]
            , span [ class "dg-project-column-expand-count" ] [ text (String.fromInt count) ]
            ]
        ]


viewProjectColumn : Model -> ProjectStatus -> Html Msg
viewProjectColumn model status =
    let
        projects =
            projectsIn model status

        issues =
            issueCount model projects
    in
    section
        [ class "dg-column dg-project-column"
        , attribute "data-column" (ProjectStatus.key status)
        , dragOver
        , on "drop" (Decode.succeed (DropProject status))
        ]
        [ header [ class "dg-column-header" ]
            [ if isSecondaryColumn status then
                button
                    [ class "dg-project-column-collapse dg-flat-button"

                    , attribute "aria-expanded" "true"
                    , onClick (ToggleColumnExpanded status)
                    ]
                    [ text (disclosure True ++ " " ++ ProjectStatus.label status) ]

              else
                span [] [ text (ProjectStatus.label status) ]
            , span [ class "dg-project-column-counts" ]
                (text (Ui.plural (List.length projects) "Project")
                    :: (if status == ProjectStatus.Active && issues > 0 then
                            [ span [ class "dg-project-column-health" ]
                                [ text (Ui.plural issues "issue") ]
                            ]

                        else
                            []
                       )
                )
            ]
        , div [ class "dg-card-list" ]
            (if List.isEmpty projects then
                [ div [ class "dg-empty-row" ] [ text ("No " ++ String.toLower (ProjectStatus.label status) ++ " Projects.") ] ]

             else
                List.concatMap (viewSection model (ProjectStatus.key status)) (statusSections model status)
            )
        ]


{-| Projects split by area, keeping each column's rank inside an area. Areas sort
alphabetically, ignoring case, with Projects that have none last. A sub-project
sits under its top-level Project's area.
-}
byArea : List Project -> List Project -> List ( Maybe String, List Project )
byArea allProjects projects =
    let
        areaOf =
            Hierarchy.area allProjects

        inArea area =
            List.filter (\project -> areaOf project == area) projects

        withoutArea =
            inArea Nothing

        areas =
            projects |> List.filterMap areaOf |> Ui.uniqueSorted |> List.sortBy String.toLower
    in
    List.map (\area -> ( Just area, inArea (Just area) )) areas
        ++ (if List.isEmpty withoutArea then
                []

            else
                [ ( Nothing, withoutArea ) ]
           )


projectsIn : Model -> ProjectStatus -> List Project
projectsIn model status =
    visibleProjects model |> List.filter (\project -> project.status == status) |> ranked


{-| A status's Projects under the area headings they stand below, in the order they are shown, those
in focus above all areas. The
short lists beside Active name the area on the row instead, and where no Project has an area
there is nothing to head.
-}
statusSections : Model -> ProjectStatus -> List ( Maybe String, List Project )
statusSections model status =
    let
        projects =
            projectsIn model status
    in
    if hasAreaBands model status then
        case List.partition .focus projects of
            ( [], rest ) ->
                areaBands model rest

            ( inFocus, rest ) ->
                ( Just "★ In focus", inFocus ) :: areaBands model rest

    else
        [ ( Nothing, projects ) ]


areaBands : Model -> List Project -> List ( Maybe String, List Project )
areaBands model projects =
    byArea model.snapshot.projects projects |> List.map (Tuple.mapFirst (Maybe.withDefault "No area" >> Just))


hasAreaBands : Model -> ProjectStatus -> Bool
hasAreaBands model status =
    (model.sections == SectionsByArea)
        && (not (isWorkFirst model) || (status == ProjectStatus.Active && not (List.isEmpty (Data.areas model.snapshot.projects))))


{-| One section of a list: a heading with its count, if it has one, then its Projects in order.
-}
viewSection : Model -> String -> ( Maybe String, List Project ) -> List (Html Msg)
viewSection model list ( heading, projects ) =
    let
        rows =
            List.map (viewProjectCard model list) projects
    in
    case heading of
        Just name ->
            [ section [ class "dg-board-section" ]
                (h3 [ class "dg-board-section-heading" ]
                    [ span [] [ text name ]
                    , span [ class "dg-board-section-count" ] [ text (String.fromInt (List.length projects)) ]
                    ]
                    :: rows
                )
            ]

        Nothing ->
            rows


{-| Whether the Active Projects are the main list with the other statuses beside it. A phone, area
columns and a board without Active keep one column each.
-}
isWorkFirst : Model -> Bool
isWorkFirst model =
    not model.isPhone && model.columnsBy == ColumnsByStatus && List.member ProjectStatus.Active model.visibleColumns


isFolded : Model -> ProjectStatus -> Bool
isFolded model status =
    isSecondaryColumn status && not (List.member status model.expandedColumns)


viewWorkFirst : Model -> List (Html Msg)
viewWorkFirst model =
    let
        ( folds, lists ) =
            ProjectStatus.board
                |> List.filter (\status -> status /= ProjectStatus.Active && List.member status model.visibleColumns)
                |> List.partition isSecondaryColumn
    in
    [ viewStatusList model ProjectStatus.Active
    , div [ class "dg-board-aside" ]
        (List.map (viewStatusList model) lists
            ++ [ if List.isEmpty folds then
                    text ""

                 else
                    div [ class "dg-project-folds" ] (List.map (viewFold model) folds)
               , keyLegend
               ]
        )
    ]


{-| The Active or the Backlog list: its name, then its rows in one outlined list.
-}
viewStatusList : Model -> ProjectStatus -> Html Msg
viewStatusList model status =
    let
        projects =
            projectsIn model status

        issues =
            issueCount model projects
    in
    section
        [ class "dg-column dg-project-column"
        , attribute "data-column" (ProjectStatus.key status)
        , dragOver
        , on "drop" (Decode.succeed (DropProject status))
        ]
        [ header [ class "dg-column-header" ]
            [ span [] [ text (ProjectStatus.label status) ]
            , span [ class "dg-column-counts" ]
                [ if issues > 0 then
                    span [ class "dg-column-attention" ]
                        [ span [ class "dg-attention-dot", attribute "aria-hidden" "true" ] []
                        , text (String.fromInt issues)
                        , Ui.srOnly
                            (if issues == 1 then
                                " needs attention"

                             else
                                " need attention"
                            )
                        ]

                  else
                    text ""
                , span [] [ text (String.fromInt (List.length projects)) ]
                ]
            , if hasAreaBands model status then
                span [ class "dg-project-grouping" ] [ text "Grouped by area" ]

              else
                text ""
            ]
        , viewListRows model status
        ]


viewListRows : Model -> ProjectStatus -> Html Msg
viewListRows model status =
    div [ class "dg-card-list" ]
        (case statusSections model status of
            [ ( Nothing, [] ) ] ->
                [ emptyList status ]

            [] ->
                [ emptyList status ]

            sections ->
                List.concatMap (viewSection model (ProjectStatus.key status)) sections
        )


emptyList : ProjectStatus -> Html Msg
emptyList status =
    div [ class "dg-empty-row" ] [ text ("No " ++ String.toLower (ProjectStatus.label status) ++ " Projects.") ]


{-| Someday/Maybe, Completed or Cancelled beside the Active list: one line until opened, and always
a place to drop a Project.
-}
viewFold : Model -> ProjectStatus -> Html Msg
viewFold model status =
    let
        folded =
            isFolded model status
    in
    section
        [ class "dg-project-fold"
        , attribute "data-column" (ProjectStatus.key status)
        , dragOver
        , on "drop" (Decode.succeed (DropProject status))
        ]
        [ div [ class "dg-project-fold-line" ]
            [ button
                [ class "dg-project-fold-toggle dg-flat-button"
                , attribute "aria-expanded" (Ui.boolAttribute (not folded))
                , onClick (ToggleColumnExpanded status)
                ]
                [ span [ attribute "aria-hidden" "true" ] [ text (disclosure (not folded)) ]
                , span [] [ text (ProjectStatus.label status) ]
                , span [ class "dg-project-fold-count" ] [ text (String.fromInt (List.length (projectsIn model status))) ]
                ]
            , if status == ProjectStatus.Someday && not (List.isEmpty (somedayQueue model)) then
                button [ onClick (Send IgnoreReply Command.OpenSomedayReview) ] [ text "Review", Ui.srOnly " Someday/Maybe" ]

              else
                text ""
            ]
        , if folded then
            text ""

          else
            viewListRows model status
        ]


{-| Only the Projects with an issue; gone while there are none.
-}
issuesButton : Model -> Html Msg
issuesButton model =
    let
        issues =
            issueCount model (List.filter (\project -> project.status == ProjectStatus.Active) model.snapshot.projects)
    in
    if model.isPhone || (issues == 0 && not model.issuesOnly) then
        text ""

    else
        button
            [ classList [ ( "dg-attention-summary", True ), ( "is-active", model.issuesOnly ) ]
            , attribute "aria-pressed" (Ui.boolAttribute model.issuesOnly)
            , onClick (ToggleIssues (not model.issuesOnly))
            ]
            [ span [ class "dg-attention-dot", attribute "aria-hidden" "true" ] []
            , text
                (if issues == 1 then
                    "1 needs attention"

                 else
                    String.fromInt issues ++ " need attention"
                )
            ]


somedayReviewButton : Model -> Html Msg
somedayReviewButton model =
    button [ onClick (Send IgnoreReply Command.OpenSomedayReview) ]
        [ text ("Review Someday/Maybe (" ++ String.fromInt (List.length (somedayQueue model)) ++ ")") ]


keyLegend : Html msg
keyLegend =
    Ui.keyLegend
        [ ( "↑↓", "Move" )
        , ( "←→", "Other list" )
        , ( "/", "Search" )
        , ( "↵", "Open" )
        , ( "N", "New Action" )
        , ( "S", "Start Sitting" )
        , ( "F", "Focus" )
        , ( "B", "Backlog" )
        , ( "A", "Active" )
        , ( "M", "Menu" )
        ]


viewProjectCard : Model -> String -> Project -> Html Msg
viewProjectCard model list project =
    article
        ([ classList
            [ ( "dg-card dg-project-card", True )
            , ( "dg-project-row", not model.isPhone )
            , ( "dg-in-focus", project.focus )
            , ( "is-selectable", model.selecting )
            , ( "is-selected", Set.member project.id model.selectedIds )
            , ( "is-drop-before", model.subprojectDropTarget == Just { status = project.status, beforeId = Just project.id } )
            ]
         , attribute "data-project-card" project.id
         , id (projectRowId project.id)
         , tabindex 0
         , attribute "role" "listitem"
         , Keys.onRowKey (projectRowId project.id) (ProjectKey project.id)
         , Html.Events.onFocus (ProjectFocused list project.id)
         , draggable (Ui.boolAttribute (not model.selecting))
         , on "dragstart" (Decode.succeed (DragStarted project.id))
         , on "dragend" (Decode.succeed DragEnded)
         , onClick
            (if model.selecting then
                ToggleSelected project.id

             else
                NoOp
            )
         ]
            ++ (case model.columnsBy of
                    ColumnsByStatus ->
                        rankDropAttributes model project

                    -- In area columns a drop changes the area, not the order.
                    ColumnsByArea ->
                        []
               )
        )
        (if model.isPhone then
            viewProjectCardContent model project

         else
            viewProjectRowContent model project
        )


{-| A Project as a row: its cover, its name and tags over one line that says what happens next,
its progress, and below that what is wrong with it, with the way out.
-}
viewProjectRowContent : Model -> Project -> List (Html Msg)
viewProjectRowContent model project =
    let
        meta =
            projectMeta project.id model

        details =
            rowDetails model project
    in
    [ if model.selecting then
        input [ class "dg-batch-checkbox", type_ "checkbox", tabindex -1, checked (Set.member project.id model.selectedIds) ] []

      else
        text ""
    , if model.showImages && not (String.isEmpty meta.imageUrl) then
        div [ class "dg-project-row-cover" ] [ img [ src meta.imageUrl, alt "" ] [] ]

      else
        text ""
    , div [ class "dg-project-row-main" ]
        [ div [ class "dg-project-row-title" ]
            (button
                [ class "dg-card-title dg-flat-button"
                , onClick
                    (if model.selecting then
                        NoOp

                     else
                        SelectProject project.id
                    )
                ]
                [ text project.title ]
                :: (if List.isEmpty project.tags then
                        []

                    else
                        [ div [ class "dg-project-tags" ] (List.map viewTag project.tags) ]
                   )
            )
        , if List.isEmpty details then
            text ""

          else
            div [ class "dg-project-row-details" ] details
        ]
    , Ui.focusBadge project.focus
    , if project.status == ProjectStatus.Active then
        progressBar (treeProgress model project) " done"

      else
        text ""
    , completeTick model project
    , button
        [ class "dg-icon-button dg-flat-button"
        , Ui.onPointer (\x y -> Send IgnoreReply (projectMenu x y model project))
        ]
        (Ui.iconLabel "•••" ("Actions for " ++ project.title))
    , Ui.maybeView meta.actionIssue
        (\issue ->
            div [ class "dg-project-row-issue" ]
                [ span [] [ text issue ]
                , div [ class "dg-project-row-ways-out" ]
                    [ Ui.maybeView meta.issueProjectId
                        (\stuck ->
                            button [ onClick (Send IgnoreReply (Command.NewActionModal (Just stuck))) ]
                                [ text "Add Action", Ui.srOnly (" to unstick " ++ project.title) ]
                        )
                    , if readyToComplete model project && not model.selecting then
                        completeButton [] project

                      else
                        text ""
                    ]
                ]
        )
    ]


{-| Completing a Project from its row or card, one press away. Once nothing is left to do in it,
the button with words takes over (`completeButton`), so there is never both.
-}
completeTick : Model -> Project -> Html Msg
completeTick model project =
    if project.status /= ProjectStatus.Active || model.selecting || readyToComplete model project then
        text ""

    else
        button [ class "dg-project-tick dg-flat-button", onClick (complete project) ]
            (Ui.iconLabel "✓" ("Complete " ++ project.title))


completeButton : List (Html.Attribute Msg) -> Project -> Html Msg
completeButton attributes project =
    button (class "dg-complete-project" :: onClick (complete project) :: attributes)
        [ span [ attribute "aria-hidden" "true" ] [ text "✓" ], text "Complete Project", Ui.srOnly (": " ++ project.title) ]


complete : Project -> Msg
complete project =
    Send IgnoreReply (Command.SetProjectStatus project.id ProjectStatus.Completed)


{-| Something was done in the Project and nothing is left: no open Action in its tree, and no
sub-project that is still Active or in the Backlog.
-}
readyToComplete : Model -> Project -> Bool
readyToComplete model project =
    let
        { done, total } =
            treeProgress model project
    in
    (project.status == ProjectStatus.Active)
        && (total > 0)
        && (done == total)
        && not
            (List.any
                (\child ->
                    child.parentProjectId
                        == Just project.id
                        && List.member child.status [ ProjectStatus.Active, ProjectStatus.Backlog ]
                )
                model.snapshot.projects
            )


{-| On a Project's page, below what it is for. It is the page's main step once nothing is left to do.
-}
completeOnPage : Model -> Project -> Html Msg
completeOnPage model project =
    if List.member project.status [ ProjectStatus.Active, ProjectStatus.Backlog ] then
        div [ class "dg-project-complete" ]
            [ completeButton [ classList [ ( "mod-cta", readyToComplete model project ) ] ] project
            , if readyToComplete model project then
                span [ class "dg-muted" ] [ text "Every Action is done." ]

              else
                text ""
            ]

    else
        text ""


{-| What a row says below the title: what holds the Project up, else its Next Action, and where it
belongs when no heading says so.
-}
rowDetails : Model -> Project -> List (Html Msg)
rowDetails model project =
    let
        meta =
            projectMeta project.id model

        open =
            treeOpenActions model project

        waiting =
            List.filter (\action -> action.status == ActionStatus.Waiting) open

        plain words =
            span [] [ text words ]

        warning words =
            span [ class "dg-project-row-warning" ] [ text words ]

        blocked =
            case meta.blockers of
                [] ->
                    []

                [ only ] ->
                    [ warning ("Blocked by " ++ only) ]

                several ->
                    [ warning ("Blocked by " ++ String.fromInt (List.length several) ++ " Projects") ]

        now =
            case ( nextAction open, waiting ) of
                ( Just action, _ ) ->
                    span [ class "dg-project-row-next" ]
                        [ span [ attribute "aria-hidden" "true" ] [ text "→ " ], Ui.srOnly "Next Action: ", text (Ui.plainTitle action.title) ]
                        :: (if List.isEmpty waiting then
                                []

                            else
                                [ plain (String.fromInt (List.length waiting) ++ " waiting") ]
                           )

                ( Nothing, first :: rest ) ->
                    if onlyWaiting model project then
                        [ warning
                            ("Only waiting: "
                                ++ Ui.plainTitle first.title
                                ++ (if List.isEmpty rest then
                                        ""

                                    else
                                        " and " ++ String.fromInt (List.length rest) ++ " more"
                                   )
                            )
                        ]

                    else
                        onCalendar ++ [ plain (String.fromInt (List.length waiting) ++ " waiting") ]

                ( Nothing, [] ) ->
                    onCalendar

        -- With no Next Action, what is planned is what happens next.
        onCalendar =
            open
                |> List.filter (\action -> action.status == ActionStatus.Scheduled)
                |> List.sortBy (\action -> Maybe.withDefault "9999" action.scheduledStart)
                |> List.head
                |> Maybe.map
                    (\action ->
                        plain (Ui.plainTitle action.title)
                            :: Ui.maybeList (Data.scheduleText model.snapshot.today action) plain
                    )
                |> Maybe.withDefault []

        linear =
            Ui.maybeList meta.linear (\issue -> span [] (text (issue.identifier ++ " ") :: linearState issue))

        activates =
            if project.status == ProjectStatus.Someday then
                Ui.maybeList project.activateAt (\date -> plain ("Activates " ++ Date.display date))

            else
                []

        area =
            if model.columnsBy == ColumnsByArea || (hasAreaBands model project.status && not project.focus) then
                []

            else
                Ui.maybeList (Hierarchy.area model.snapshot.projects project) plain

        lineage =
            if project.parentProjectId /= Nothing && meta.breadcrumb /= project.title then
                [ plain meta.breadcrumb ]

            else
                []
    in
    if project.status == ProjectStatus.Active then
        blocked ++ linear ++ now ++ lineage ++ area

    else
        blocked ++ linear ++ activates ++ lineage ++ area


viewProjectCardContent : Model -> Project -> List (Html Msg)
viewProjectCardContent model project =
    let
        meta =
            projectMeta project.id model

        openActions =
            treeOpenActions model project

        -- What the zeros would only make noise about is left out.
        facts =
            List.filterMap identity
                [ countOf (List.length openActions) (\count -> String.fromInt count ++ " open")
                , countOf meta.activeSubprojects (\count -> Ui.plural count "sub-project")
                , countOf meta.supportFiles (\count -> Ui.plural count "file")
                , Maybe.map (\reviewed -> "Reviewed " ++ Date.display reviewed) project.reviewed
                ]

        countOf count describe =
            if count > 0 then
                Just (describe count)

            else
                Nothing

        selected =
            Set.member project.id model.selectedIds
    in
    [ if model.showImages && not (String.isEmpty meta.imageUrl) then
        div [ class "dg-project-card-image" ] [ img [ src meta.imageUrl, alt "" ] [] ]

      else
        text ""
    , div [ class "dg-card-title-row" ]
        [ if model.selecting then
            input [ class "dg-batch-checkbox", type_ "checkbox", checked selected ] []

          else
            text ""
        , button
            [ class "dg-card-title dg-flat-button"

            , onClick
                (if model.selecting then
                    NoOp

                 else
                    SelectProject project.id
                )
            ]
            [ text project.title ]
        , Ui.focusBadge project.focus
        , completeTick model project
        , button
            [ class "dg-icon-button dg-flat-button"
            , Ui.onPointer (\x y -> Send IgnoreReply (projectMenu x y model project))
            ]
            (Ui.iconLabel "•••" ("Actions for " ++ project.title))
        ]
    , if meta.breadcrumb /= project.title then
        div [ class "dg-project-lineage" ] [ text meta.breadcrumb ]

      else
        text ""
    , -- The area already heads the column or section the card sits in, except above all areas.
      if model.columnsBy == ColumnsByArea || (model.sections == SectionsByArea && not project.focus) then
        text ""

      else
        Ui.maybeView (Hierarchy.area model.snapshot.projects project) (\area -> div [ class "dg-project-area" ] [ text area ])
    , div [ class "dg-project-tags" ] (List.map viewTag project.tags)
    , Ui.maybeView (nextAction openActions)
        (\action ->
            div [ class "dg-project-next" ]
                [ span [ attribute "aria-hidden" "true" ] [ text "→" ]
                , span [] [ Ui.srOnly "Next Action: ", text (Ui.plainTitle action.title) ]
                ]
        )
    , blockedBy meta.blockers
    , if onlyWaiting model project then
        div [] [ waitingOnlyBadge ]

      else
        text ""
    , if List.isEmpty facts then
        text ""

      else
        div [ class "dg-project-facts" ] [ text (String.join " · " facts) ]
    , Ui.maybeView meta.linear
        (\issue -> div [ class "dg-project-facts" ] (text (issue.identifier ++ " ") :: linearState issue))
    , if project.status == ProjectStatus.Someday then
        Ui.maybeView project.activateAt (\date -> div [ class "dg-project-reviewed" ] [ text ("Activates " ++ Date.display date) ])

      else
        text ""
    , Ui.maybeView meta.actionIssue (\issue -> div [ class "dg-project-health" ] [ text issue ])
    , if readyToComplete model project && not model.selecting then
        completeButton [] project

      else
        text ""
    ]


{-| A top-level card accepts another top-level Project dropped before it, which
ranks its column. Sub-projects are ranked on their parent's board instead.
-}
rankDropAttributes : Model -> Project -> List (Html.Attribute Msg)
rankDropAttributes model project =
    let
        draggingTopLevel =
            model.draggedProject |> Maybe.map (isTopLevel model) |> Maybe.withDefault False
    in
    if project.parentProjectId == Nothing && draggingTopLevel then
        [ Html.Events.custom "dragover"
            (Decode.succeed { message = DragOverSubproject project.status (Just project.id), stopPropagation = True, preventDefault = True })
        , Html.Events.custom "drop"
            (Decode.succeed { message = DropSubproject project.status (Just project.id), stopPropagation = True, preventDefault = True })
        ]

    else
        []


viewTag : String -> Html Msg
viewTag tag =
    span [] [ text ("#" ++ tag) ]


viewDetail : Model -> Project -> Html Msg
viewDetail model project =
    if model.isPhone then
        viewPhoneDetail model project

    else
        viewPageDetail model project


{-| A Project everywhere but on a phone: one bar, then what the Project is for beside its cover,
the work on the left, and its diary and material on the right (below the work in a narrow pane).
-}
viewPageDetail : Model -> Project -> Html Msg
viewPageDetail model project =
    let
        parent =
            project.parentProjectId |> Maybe.andThen (\parentId -> Data.findProject parentId model.snapshot.projects)

        bar =
            div [ class "dg-toolbar dg-one-bar dg-project-bar" ]
                [ Ui.maybeView parent (\item -> button [ class "dg-parent-back", onClick (SelectProject item.id) ] [ span [ class "dg-parent-back-label" ] [ text ("← " ++ item.title) ] ])
                , button [ onClick BackToBoard ] [ text "← Projects" ]
                , viewDetailTabs model
                    Nothing
                    (case Maybe.map (\detail -> Support.count detail.material) model.detail of
                        Just 0 ->
                            Nothing

                        count ->
                            count
                    )
                , button [ class "dg-bar-end", onClick (Send IgnoreReply (Command.OpenFile project.file.path)) ] [ text "Open note" ]
                , button [ onClick (Send IgnoreReply (Command.EditProjectModal project.id)) ] [ text "Edit" ]
                , Ui.moreToggle { open = model.controlsOpen, active = 0 } ToggleControls
                , button [ onClick (Send IgnoreReply (Command.OpenSitting project.id)) ] [ text "Start Sitting" ]
                , button [ classList [ ( "mod-cta", not (readyToComplete model project) ) ], onClick (Send IgnoreReply (Command.NewActionModal (Just project.id))) ] [ text "New Action" ]
                , div [ class "dg-more-controls" ]
                    [ button [ onClick (Send IgnoreReply (Command.PlanProject project.id)) ] [ text "Plan…" ]
                    , button [ onClick (Send IgnoreReply (Command.ChatAboutProject project.id)) ] [ text "Chat…" ]
                    , button [ onClick (Send IgnoreReply (Command.ImportActionsModal project.id)) ] [ text "Import Actions…" ]
                    , button [ onClick (Send IgnoreReply (Command.ImportSubprojectsModal project.id)) ] [ text "Import sub-projects…" ]
                    , newImageButton model project
                    , linearButton model project
                    ]
                ]

        -- A stuck sub-project says so on its own row, so only what no row shows is said on top.
        toldBelow =
            List.any (\child -> (projectMeta child.id model).actionIssue /= Nothing) (activeChildren model project)
    in
    div [ classList [ ( "dg-view dg-project-detail dg-project-page", True ), ( "is-controls-open", model.controlsOpen ) ] ]
        [ bar
        , if toldBelow then
            text ""

          else
            Ui.maybeView (projectMeta project.id model).actionIssue
                (\issue -> div [ class "dg-warning" ] [ text ("Action issue: " ++ issue) ])
        , case model.detailTab of
            -- A tag of its own per tab, so each starts at its top (see `viewPhoneDetail`).
            OverviewTab ->
                main_ [ class "dg-project-detail-content", attribute "role" "tabpanel" ]
                    [ viewHero model project
                    , div [ class "dg-project-columns" ]
                        [ div [ class "dg-project-work" ]
                            [ viewActionGroups model project
                            , viewPlanSteps model project
                            , viewPlanIdeas model project
                            , viewSubprojectList model project
                            , viewAgent model project
                            ]
                        , div [ class "dg-project-aside" ]
                            [ viewAsideDiary model
                            , viewAsideSupport model
                            ]
                        ]
                    ]

            SupportTab ->
                section [ class "dg-project-detail-content", attribute "role" "tabpanel" ]
                    (case model.detail of
                        Just detail ->
                            List.map (Html.map SupportMsg) (Support.view detail.material model.support)

                        Nothing ->
                            []
                    )
        ]


{-| What the Project is for: its title, desired outcome and purpose, how far it has come, and its cover.
-}
viewHero : Model -> Project -> Html Msg
viewHero model project =
    let
        meta =
            projectMeta project.id model

        outcome =
            Maybe.map .desiredOutcome model.detail |> Maybe.withDefault ""

        purpose =
            Maybe.map .purpose model.detail |> Maybe.withDefault ""

        fact words =
            span [] [ text words ]
    in
    header [ class "dg-project-hero" ]
        [ div [ class "dg-project-hero-text" ]
            [ div [ class "dg-project-hero-title" ]
                [ h2 [] [ text project.title ]
                , span [ class ("dg-status dg-status-" ++ ProjectStatus.key project.status) ] [ text (ProjectStatus.label project.status) ]
                , focusToggle project
                , if onlyWaiting model project then
                    waitingOnlyBadge

                  else
                    text ""
                ]
            , viewLinear model project
            , if model.detail == Nothing then
                span [ class "dg-muted" ] [ text "Loading…" ]

              else if model.outcomeEditing then
                outcomeEditor model

              else if String.isEmpty outcome then
                p [ class "dg-project-hero-empty" ] [ text "No desired outcome yet. What will be true when this Project is complete?" ]

              else
                div [ class "dg-project-hero-outcome" ] [ Ui.srOnly "Desired outcome: ", markdownView outcome project.file.path ]
            , if String.isEmpty purpose then
                text ""

              else
                div [ class "dg-project-hero-purpose" ] [ span [] [ text "Why:" ], markdownView purpose project.file.path ]
            , div [ class "dg-project-hero-facts" ]
                ([ progressBar (treeProgress model project) " Actions done"
                 , Ui.maybeView (Hierarchy.area model.snapshot.projects project) fact
                 , if String.isEmpty meta.created then
                    text ""

                   else
                    fact ("Started " ++ Date.display meta.created)
                 , Ui.maybeView project.reviewed (\date -> fact ("Reviewed " ++ Date.display date))
                 ]
                    ++ (if model.outcomeEditing || model.detail == Nothing then
                            []

                        else
                            [ button [ class "dg-quiet-button dg-flat-button", onClick BeginOutcome ]
                                [ text
                                    (if String.isEmpty outcome then
                                        "Write outcome"

                                     else
                                        "Edit outcome"
                                    )
                                ]
                            ]
                       )
                )
            , completeOnPage model project
            ]
        , viewCover model project
        ]


{-| The Project's picture. Without one of its own it shows the default image, muted, with "Create image"
on top; while one is being created, the same spot says so. Replacing a picture waits under More
(`newImageButton`), out of the way of a stray click.
-}
viewCover : Model -> Project -> Html Msg
viewCover model project =
    let
        imageUrl =
            (projectMeta project.id model).imageUrl

        creating =
            List.member project.id model.agent.creatingImages

        overlay =
            if creating then
                Just
                    (div [ class "dg-project-cover-note", attribute "role" "status" ]
                        [ span [] [ text "Creating image…" ], span [ class "dg-muted" ] [ text "Takes a minute or more" ] ]
                    )

            else if model.agent.available && not (hasOwnImage model project) then
                Just (button [ onClick (Send IgnoreReply (Command.CreateProjectImage project.id)) ] [ text "Create image" ])

            else
                Nothing
    in
    if String.isEmpty imageUrl && overlay == Nothing then
        text ""

    else
        div [ classList [ ( "dg-project-cover", True ), ( "is-muted", overlay /= Nothing ) ] ]
            [ if String.isEmpty imageUrl then
                text ""

              else
                img [ src imageUrl, alt ("Main image for " ++ project.title) ] []
            , Maybe.withDefault (text "") overlay
            ]


{-| Whether the picture shown is the Project's own: not the default image, nor a file that is gone.
-}
hasOwnImage : Model -> Project -> Bool
hasOwnImage model project =
    project.image /= Nothing && not (String.isEmpty (projectMeta project.id model).imageUrl)


{-| Draws a new picture for a Project that has one. Only the Mac can, so nowhere else shows it.
-}
newImageButton : Model -> Project -> Html Msg
newImageButton model project =
    if model.agent.available && hasOwnImage model project then
        button
            [ disabled (List.member project.id model.agent.creatingImages)
            , onClick (Send IgnoreReply (Command.CreateProjectImage project.id))
            ]
            [ text "Create a new image" ]

    else
        text ""


{-| The Linear issue a Project is: its number, which opens it, then its status and what else matters there.
-}
viewLinear : Model -> Project -> Html Msg
viewLinear model project =
    Ui.maybeView (projectMeta project.id model).linear
        (\issue ->
            div [ class "dg-project-linear" ]
                (Ui.srOnly "Linear issue: "
                    :: (if String.isEmpty issue.url then
                            span [] [ text issue.identifier ]

                        else
                            button [ class "dg-flat-button", onClick (Send IgnoreReply (Command.OpenLink issue.url)) ]
                                [ text issue.identifier, span [ attribute "aria-hidden" "true" ] [ text "\u{00A0}↗" ], Ui.srOnly " in Linear" ]
                       )
                    :: span [ class "dg-project-linear-state" ] (linearState issue)
                    :: List.map (\words -> span [] [ text words ]) issue.facts
                    ++ [ if (projectMeta project.id model).canLinkLinear then
                            button [ class "dg-flat-button", onClick (Send IgnoreReply (Command.LinkLinearIssue project.id)) ]
                                [ text "Change…", Ui.srOnly " the Linear issue" ]

                         else
                            text ""
                       ]
                )
        )


{-| The status as Linear shows it: its symbol and its name.
-}
linearState : LinearIssue -> List (Html Msg)
linearState issue =
    [ Ui.maybeView issue.icon
        (\icon ->
            span
                [ class ("dg-linear-icon is-" ++ icon.kind)
                , attribute "aria-hidden" "true"

                -- Elm's own `style` drops custom properties.
                , attribute "style"
                    ((if String.isEmpty icon.color then
                        ""

                      else
                        "--dg-linear-color: " ++ icon.color ++ "; "
                     )
                        ++ "--dg-linear-part: "
                        ++ String.fromInt icon.part
                        ++ "%"
                    )
                ]
                []
        )
    , text issue.state
    ]


{-| Under More: links the Project to a Linear issue, or ends that.
-}
linearButton : Model -> Project -> Html Msg
linearButton model project =
    let
        meta =
            projectMeta project.id model
    in
    case ( meta.linear, meta.canLinkLinear ) of
        ( Just issue, _ ) ->
            button [ onClick (Send IgnoreReply (Command.UnlinkLinearIssue project.id)) ] [ text ("Unlink " ++ issue.identifier) ]

        ( Nothing, True ) ->
            button [ onClick (Send IgnoreReply (Command.LinkLinearIssue project.id)) ] [ text "Link Linear issue…" ]

        ( Nothing, False ) ->
            text ""


{-| A section's title with its count, and what can be done there on the right.
-}
sectionHeading : String -> Int -> List (Html Msg) -> Html Msg
sectionHeading label count actions =
    div [ class "dg-detail-section-heading" ]
        [ h3 [ class "dg-detail-eyebrow" ] [ text label ]
        , if count == 0 then
            text ""

          else
            span [ class "dg-detail-count" ] [ text (String.fromInt count) ]
        , div [ class "dg-detail-section-actions" ] actions
        ]


{-| The heading of one status inside a list: its name, its count and how many of it need attention.
-}
bandHeading : String -> { count : Int, attention : Int } -> List (Html Msg) -> Html Msg
bandHeading label { count, attention } actions =
    div [ class "dg-list-band" ]
        ([ h3 [] [ text label ]
         , span [ class "dg-detail-count" ] [ text (String.fromInt count) ]
         , if attention == 0 then
            text ""

           else
            span [ class "dg-column-attention" ]
                [ span [ class "dg-attention-dot", attribute "aria-hidden" "true" ] []
                , text (String.fromInt attention)
                , Ui.srOnly " need attention"
                ]
         ]
            ++ actions
        )


{-| The tree's open Actions by status: what can be done, what is waited for, what has its day.
In each, those in focus come first, then those that need attention.
-}
viewActionGroups : Model -> Project -> Html Msg
viewActionGroups model project =
    let
        today =
            model.snapshot.today

        tree =
            treeOpenActions model project

        completed =
            List.filter (\action -> action.status == ActionStatus.Done) (projectActions model project)

        place =
            { today = today, place = "open", projectName = subprojectPath model project, showStatus = False }

        group status =
            let
                ( urgent, others ) =
                    tree
                        |> List.filter (\action -> action.status == status)
                        |> List.partition (Data.needsAttention today)

                actions =
                    Data.focusFirst (urgent ++ others)
            in
            if List.isEmpty actions then
                []

            else
                bandHeading (ActionStatus.label status) { count = List.length actions, attention = List.length urgent } []
                    :: List.map (viewActionRow place) actions
    in
    section [ class "dg-detail-section dg-project-actions-panel" ]
        [ sectionHeading "Actions" (List.length tree) []
        , div [ class "dg-list" ]
            ((if List.isEmpty tree then
                [ div [ class "dg-list-empty" ] [ text "No open Actions." ] ]

              else
                List.concatMap group [ ActionStatus.Next, ActionStatus.Waiting, ActionStatus.Scheduled ]
             )
                ++ (if List.isEmpty completed then
                        []

                    else
                        div [ class "dg-list-foot" ]
                            [ footToggle "Completed" (List.length completed) model.showCompleted ToggleCompleted ]
                            :: (if model.showCompleted then
                                    List.map (viewActionRow { place | place = "done", projectName = always Nothing }) completed

                                else
                                    []
                               )
                   )
            )
        ]


{-| What a list holds besides what it shows, folded into its last line.
-}
footToggle : String -> Int -> Bool -> Msg -> Html Msg
footToggle label count open toggle =
    button [ class "dg-list-toggle dg-flat-button", attribute "aria-expanded" (Ui.boolAttribute open), onClick toggle ]
        [ text (disclosure open ++ " " ++ label ++ " " ++ String.fromInt count) ]


{-| The sub-projects as one list, a part per status. Rows can be dragged within a status and between them.
-}
viewSubprojectList : Model -> Project -> Html Msg
viewSubprojectList model project =
    let
        children =
            List.filter (\child -> child.parentProjectId == Just project.id) model.snapshot.projects
                |> List.sortWith Hierarchy.compareByOrder

        tags =
            children |> List.concatMap .tags |> Ui.uniqueSorted

        visible =
            List.filter (\child -> Set.toList model.tagFilters |> List.all (\tag -> List.member tag child.tags)) children

        withStatus status =
            List.filter (\child -> child.status == status) visible

        folded =
            List.filter (\status -> not (List.isEmpty (withStatus status))) secondaryStatuses

        isOpen status =
            Set.member (ProjectStatus.key status) model.openSecondary

        newSubproject status label name =
            button [ class "dg-quiet-button dg-flat-button", onClick (Send IgnoreReply (Command.NewProjectModal (Just project.id) status)) ]
                (Ui.iconLabel label name)
    in
    section [ class "dg-detail-section dg-subprojects-panel" ]
        [ sectionHeading "Sub-projects"
            (List.length visible)
            [ if List.isEmpty tags then
                text ""

              else
                button [ class "dg-quiet-button dg-flat-button", attribute "aria-expanded" (Ui.boolAttribute model.tagsOpen), onClick ToggleTagsOpen ]
                    [ text "Filter by tag" ]
            , newSubproject ProjectStatus.Active "+ New sub-project" "New sub-project"
            ]
        , if model.tagsOpen && not (List.isEmpty tags) then
            tagToolbar model tags

          else
            text ""
        , if List.isEmpty children then
            p [ class "dg-list-none" ] [ text "None. Split the Project when a part of it needs its own outcome." ]

          else
            div [ class "dg-list" ]
                (viewSubprojectBand model ProjectStatus.Active (withStatus ProjectStatus.Active) []
                    :: viewSubprojectBand model
                        ProjectStatus.Backlog
                        (withStatus ProjectStatus.Backlog)
                        [ newSubproject ProjectStatus.Backlog "+ New" "New Backlog sub-project" ]
                    :: (if List.isEmpty folded then
                            []

                        else
                            div [ class "dg-list-foot" ]
                                (List.map
                                    (\status -> footToggle (ProjectStatus.label status) (List.length (withStatus status)) (isOpen status) (ToggleSecondary status))
                                    folded
                                )
                                :: List.map (\status -> viewSubprojectBand model status (withStatus status) []) (List.filter isOpen folded)
                       )
                )
        ]


viewSubprojectBand : Model -> ProjectStatus -> List Project -> List (Html Msg) -> Html Msg
viewSubprojectBand model status projects actions =
    let
        attention =
            List.length (List.filter (\child -> (projectMeta child.id model).actionIssue /= Nothing) projects)
    in
    div
        [ class "dg-subproject-band"
        , attribute "data-subproject-column" (ProjectStatus.key status)
        , Ui.preventDefaultOn "dragover" (DragOverSubproject status Nothing)
        , on "drop" (Decode.succeed (DropSubproject status Nothing))
        ]
        (bandHeading (ProjectStatus.label status) { count = List.length projects, attention = attention } actions
            :: List.map (viewSubprojectRow model) projects
            ++ (if model.subprojectDropTarget == Just { status = status, beforeId = Nothing } then
                    [ div [ class "dg-subproject-drop-line", attribute "aria-hidden" "true" ] [] ]

                else
                    []
               )
        )


{-| A sub-project as a row: what comes next in it, what it waits for or that it is stuck, and how far it is.
-}
viewSubprojectRow : Model -> Project -> Html Msg
viewSubprojectRow model project =
    let
        meta =
            projectMeta project.id model

        open =
            treeOpenActions model project

        planned =
            plannedNext model project
    in
    article (class "dg-subproject-row" :: subprojectAttributes model project)
        [ subprojectCheckbox project
        , div [ class "dg-subproject-row-main" ]
            [ div [ class "dg-subproject-row-title" ]
                [ button [ class "dg-subproject-title dg-flat-button", onClick (SelectProject project.id) ] [ text project.title ]
                , if List.isEmpty project.tags then
                    text ""

                  else
                    div [ class "dg-project-tags" ] (List.map viewTag project.tags)
                ]
            , Ui.maybeView (nextAction open)
                (\action -> div [ class "dg-subproject-row-next" ] [ text ("Next: " ++ Ui.plainTitle action.title) ])
            , if onlyWaiting model project then
                div [] [ waitingOnlyBadge ]

              else
                text ""
            , blockedBy meta.blockers
            , Ui.maybeView meta.actionIssue (\issue -> div [ class "dg-subproject-row-issue" ] [ text issue ])
            , Ui.maybeView planned viewPlannedNext
            ]
        , if meta.actionIssue /= Nothing && List.isEmpty open then
            button
                [ class "dg-subproject-row-add"
                , onClick
                    (case planned of
                        Just step ->
                            organisePlanned step "action"

                        Nothing ->
                            Send IgnoreReply (Command.NewActionModal (Just project.id))
                    )
                ]
                (Ui.iconLabel "Add Action" ("Add an Action to " ++ project.title))

          else
            progressBar (treeProgress model project) ""
        , subprojectMenuButton model project
        ]


{-| The diary beside the work: a line to write in, which grows once written in, and the latest entries.
-}
viewAsideDiary : Model -> Html Msg
viewAsideDiary model =
    let
        blank =
            String.isEmpty (String.trim model.diaryDraft)
    in
    section [ class "dg-detail-section dg-project-diary-panel" ]
        [ sectionHeading "Diary" (Maybe.map (.diary >> List.length) model.detail |> Maybe.withDefault 0) []
        , div [ class "dg-diary-add" ]
            [ Ui.labelled "New diary entry"
                (textarea
                    [ value model.diaryDraft
                    , rows
                        (if String.isEmpty model.diaryDraft then
                            1

                         else
                            4
                        )
                    , placeholder "Observation or decision…"
                    , onInput DiaryChanged
                    , Ui.onModEnter AddDiaryEntry
                    ]
                    []
                )
            , if blank then
                text ""

              else
                button [ onClick AddDiaryEntry ] [ text ("Add entry (" ++ saveChord model ++ ")") ]
            ]
        , diaryEntries model 2
        ]


{-| The first of the support material, each a click away; the tab has all of it and the ways to add more.
-}
viewAsideSupport : Model -> Html Msg
viewAsideSupport model =
    let
        count =
            Maybe.map (.material >> Support.count) model.detail |> Maybe.withDefault 0
    in
    section [ class "dg-detail-section dg-project-support-summary" ]
        [ sectionHeading "Support material"
            count
            [ button [ class "dg-quiet-button dg-flat-button", onClick (SelectTab SupportTab) ]
                [ text
                    (if count == 0 then
                        "Add…"

                     else
                        "Show all"
                    )
                ]
            ]
        , case model.detail of
            Nothing ->
                span [ class "dg-muted" ] [ text "Loading…" ]

            Just detail ->
                if count == 0 then
                    p [ class "dg-list-none" ] [ text "Notes, files and links for this Project show up here." ]

                else
                    div [] (List.map (Html.map SupportMsg) (Support.summary 8 detail.material))
        ]


{-| A Project on a phone: one column under a header, the material on a tab of its own.
-}
viewPhoneDetail : Model -> Project -> Html Msg
viewPhoneDetail model project =
    let
        meta =
            projectMeta project.id model

        parent =
            project.parentProjectId |> Maybe.andThen (\parentId -> Data.findProject parentId model.snapshot.projects)

        imageUrl =
            meta.imageUrl

        -- The cover, as a banner over both tabs: the page should look like this Project. It
        -- scrolls away with the tab, so on a small window it doesn't keep a third of the page.
        banner =
            if String.isEmpty imageUrl then
                []

            else
                [ div [ class "dg-project-main-image dg-project-banner" ] [ img [ src imageUrl, alt ("Main image for " ++ project.title) ] [] ] ]

        completedActions =
            List.filter (\action -> action.status == ActionStatus.Done) (projectActions model project)
    in
    div [ classList [ ( "dg-view dg-project-detail", True ), ( "is-controls-open", model.controlsOpen ) ] ]
        [ header [ class "dg-view-header" ]
            [ div [ class "dg-detail-heading" ]
                [ Ui.maybeView parent (\item -> button [ class "dg-parent-back", onClick (SelectProject item.id) ] [ span [ class "dg-parent-back-label" ] [ text ("← " ++ item.title) ] ])
                , button [ onClick BackToBoard ] [ text "← Projects" ]
                , h2 [] [ text project.title ]
                , span [ class ("dg-status dg-status-" ++ ProjectStatus.key project.status) ] [ text (ProjectStatus.label project.status) ]
                , if onlyWaiting model project then
                    waitingOnlyBadge

                  else
                    text ""
                , focusToggle project
                , progressRing model project
                , viewLinear model project
                ]
            , div [ class "dg-header-actions" ]
                [ button [ onClick (Send IgnoreReply (Command.PlanProject project.id)) ] [ text "Plan…" ]
                , button [ onClick (Send IgnoreReply (Command.ChatAboutProject project.id)) ] [ text "Chat…" ]
                , button [ class "dg-bar-main", onClick (Send IgnoreReply (Command.OpenSitting project.id)) ] [ text "Start Sitting" ]
                , button [ onClick (Send IgnoreReply (Command.OpenFile project.file.path)) ] [ text "Open note" ]
                , button [ onClick (Send IgnoreReply (Command.EditProjectModal project.id)) ] [ text "Edit" ]
                , linearButton model project
                , Ui.moreToggle { open = model.controlsOpen, active = 0 } ToggleControls
                ]
            ]
        , Ui.maybeView meta.actionIssue
            (\issue -> div [ class "dg-warning" ] [ text ("Action issue: " ++ issue) ])
        , viewDetailTabs model
            (Just (List.length (treeOpenActions model project)))
            (Maybe.map (\detail -> Support.count detail.material) model.detail)
        , -- A tag of its own per tab: Elm then draws the other tab as a new element, which starts at
          -- its top, instead of reusing one scrolled to wherever this tab was.
          (case model.detailTab of
            OverviewTab ->
                main_

            SupportTab ->
                section
          )
            [ class "dg-project-detail-content", attribute "role" "tabpanel" ]
            (banner
                ++ (case model.detailTab of
                        OverviewTab ->
                            [ viewOutcome model project
                            , viewPlanIdeas model project
                            , viewActionsSection model project completedActions
                            , viewPlanSteps model project
                            , viewSubprojects model project
                            , viewDiary model
                            , viewAgent model project
                            ]

                        SupportTab ->
                            case model.detail of
                                Just detail ->
                                    List.map (Html.map SupportMsg) (Support.view detail.material model.support)

                                Nothing ->
                                    []
                   )
            )
        ]


{-| The Project's agent runs: status, cost, the agent's questions with a place to
answer them, and the way to its report. Also what delegating has cost this tree.
-}
viewAgent : Model -> Project -> Html Msg
viewAgent model project =
    let
        runs =
            List.filter (\run -> run.projectId == project.id) model.agent.runs

        cost =
            Dict.get project.id model.agent.costs
    in
    if not (model.agent.available || model.agent.handoff) && List.isEmpty runs then
        text ""

    else
        -- Drawn like the page's other lists: a heading with words beside it, then one outlined box with a row per run.
        section [ class "dg-detail-section dg-agent-panel" ]
            [ sectionHeading "Agent runs"
                (List.length runs)
                [ Ui.maybeView cost (\amounts -> span [ class "dg-agent-cost" ] [ text (costSummary amounts) ])
                , if model.agent.available || model.agent.handoff then
                    button [ class "dg-quiet-button dg-flat-button", onClick (Send IgnoreReply (Command.DelegateProject project.id)) ] [ text "+ Delegate to agent…" ]

                  else
                    text ""
                ]
            , if List.isEmpty runs then
                p [ class "dg-list-none" ] [ text "None yet. An agent works on a copy of what you give it and adds its results to the Project Material." ]

              else
                div [ class "dg-list dg-agent-runs" ] (List.map (viewAgentRun model) runs)
            ]


viewAgentRun : Model -> AgentRun -> Html Msg
viewAgentRun model run =
    let
        active =
            List.member run.status [ "queued", "starting", "running", "waiting" ]

        -- This Mac has its run folder.
        local =
            model.agent.available && run.runtime /= "remote"

        -- A local run costs nothing, and a Codex run is paid by the ChatGPT plan; what matters there is
        -- which model it used and what it could reach.
        spent =
            if run.runtime == "remote" then
                run.model

            else if run.runtime == "lamdera" then
                "Code: "
                    ++ run.repository
                    ++ (if String.isEmpty run.branch then
                            ""

                        else
                            " · " ++ run.branch
                       )

            else if run.runtime == "codex" then
                "ChatGPT plan (Codex): " ++ run.model

            else if run.runtime == "local" then
                String.join " · "
                    ((case run.harness of
                        "smolagents" ->
                            "Local (smolagents): " ++ run.model

                        "qwen-agent" ->
                            "Local (Qwen-Agent): " ++ run.model

                        _ ->
                            "Local: " ++ run.model
                     )
                        :: (if run.wholeVault then
                                [ "whole vault" ]

                            else
                                []
                           )
                        ++ (if run.offline then
                                [ "offline" ]

                            else
                                []
                           )
                    )

            else
                case run.costUsd of
                    Just amount ->
                        usd amount ++ " of " ++ usd run.budgetUsd

                    Nothing ->
                        "Budget " ++ usd run.budgetUsd
    in
    article [ classList [ ( "dg-agent-run", True ), ( "is-waiting", run.status == "waiting" ) ] ]
        [ div [ class "dg-agent-run-heading" ]
            [ div []
                [ strong [] [ text run.statusText ]
                , span [ class "dg-agent-run-meta" ] [ text (Date.display run.createdAt ++ " · " ++ spent) ]
                ]
            , div [ class "dg-detail-section-actions" ]
                [ if String.isEmpty run.reportPath then
                    text ""

                  else
                    button [ class "dg-quiet-button dg-flat-button", onClick (Send IgnoreReply (Command.OpenFile run.reportPath)) ] [ text "Open report" ]
                , linkButton "Pull request" run.pullRequestUrl
                , linkButton "Preview" run.previewUrl
                , -- Merges the base branch into the open pull request, resolving conflicts, and checks it again.
                  if model.agent.available && run.canUpdate then
                    button [ class "dg-quiet-button dg-flat-button", onClick (Send IgnoreReply (Command.UpdateCodeRun run.id)) ] [ text "Update branch" ]

                  else
                    text ""
                , if active then
                    button [ class "dg-quiet-button dg-quiet-danger dg-flat-button", onClick (Send IgnoreReply (Command.StopAgentRun run.id)) ]
                        [ text
                            (if run.status == "queued" then
                                "Remove from queue"

                             else
                                "Stop"
                            )
                        ]

                  else
                    text ""
                , -- Opens the Delegate dialog filled in from this run, to adjust and start again. A code run
                  -- can also follow up on a finished one: it continues on the same branch and pull request.
                  if model.agent.available && run.runtime == "lamdera" && run.status == "finished" then
                    button [ class "dg-quiet-button dg-flat-button", onClick (Send IgnoreReply (Command.RerunAgentRun run.id)) ] [ text "Follow up…" ]

                  else if local && List.member run.status [ "failed", "stopped", "interrupted" ] then
                    button [ class "dg-quiet-button dg-flat-button", onClick (Send IgnoreReply (Command.RerunAgentRun run.id)) ] [ text "Run again…" ]

                  else
                    text ""
                , -- Ended runs only; the host asks first, since the run folder has no trash.
                  if local && not active then
                    button [ class "dg-quiet-button dg-quiet-danger dg-flat-button", onClick (Send IgnoreReply (Command.DeleteAgentRun run.id)) ] [ text "Delete…" ]

                  else
                    text ""
                ]
            ]
        , div [] (List.map (viewAgentQuestion model run) run.questions)
        , viewAgentActivity run
        ]


{-| A button that opens a link a run published, when it published one.
-}
linkButton : String -> String -> Html Msg
linkButton label url =
    if String.isEmpty url then
        text ""

    else
        button [ class "dg-quiet-button dg-flat-button", onClick (Send IgnoreReply (Command.OpenLink url)) ] [ text label ]


{-| What the agent is doing, folded away: the collapsed line shows its latest step, so
progress is visible without opening it. The box keeps its open state across updates,
since it is left to the browser.
-}
viewAgentActivity : AgentRun -> Html Msg
viewAgentActivity run =
    case run.activity of
        [] ->
            text ""

        latest :: _ ->
            node "details"
                [ class "dg-agent-activity" ]
                [ node "summary"
                    []
                    [ span [ class "dg-agent-activity-label" ] [ text "What it's doing" ]
                    , span [ class "dg-agent-activity-latest" ] [ text (activityLabel latest.kind ++ " " ++ latest.text) ]
                    ]
                , Html.ul [ class "dg-agent-activity-list" ]
                    (List.map
                        (\entry ->
                            Html.li [ classList [ ( "dg-agent-activity-entry", True ), ( "is-" ++ entry.kind, True ) ] ]
                                [ span [ class "dg-agent-activity-time" ] [ text entry.at ]
                                , span [] [ text (activityLabel entry.kind ++ " " ++ entry.text) ]
                                ]
                        )
                        run.activity
                    )
                ]


{-| A symbol and a word, so the kind of step is not told by colour or symbol alone.
-}
activityLabel : String -> String
activityLabel kind =
    case kind of
        "thought" ->
            "💭 Thinking:"

        "tool" ->
            "🔧"

        _ ->
            "🤖"


viewAgentQuestion : Model -> AgentRun -> AgentQuestion -> Html Msg
viewAgentQuestion model run question =
    let
        key =
            answerKey run.id question.id

        draft =
            Dict.get key model.agentAnswers |> Maybe.withDefault ""
    in
    div [ class "dg-agent-question" ]
        [ p [ class "dg-agent-question-text" ] [ text ("❓ " ++ question.question) ]
        , Ui.labelled "Your answer"
            (textarea
                [ rows 3
                , value draft
                , placeholder "Your answer…"
                , onInput (AgentAnswerChanged key)
                , Ui.onModEnter (SendAgentAnswer run.id question.id)
                ]
                []
            )
        , div [ class "dg-agent-question-actions" ]
            [ button
                [ class "mod-cta"
                , disabled (String.isEmpty (String.trim draft))
                , onClick (SendAgentAnswer run.id question.id)
                ]
                [ text "Answer" ]
            ]
        ]


answerKey : String -> String -> String
answerKey runId questionId =
    runId ++ "/" ++ questionId


costSummary : { own : Float, tree : Float } -> String
costSummary amounts =
    if amounts.tree > amounts.own then
        "Agent cost: " ++ usd amounts.own ++ " here, " ++ usd amounts.tree ++ " with sub-projects"

    else
        "Agent cost: " ++ usd amounts.own


usd : Float -> String
usd amount =
    let
        cents =
            round (amount * 100)
    in
    "$" ++ String.fromInt (cents // 100) ++ "." ++ String.padLeft 2 '0' (String.fromInt (modBy 100 cents))


viewDetailTabs : Model -> Maybe Int -> Maybe Int -> Html Msg
viewDetailTabs model openCount supportCount =
    let
        tab target label count =
            button
                [ classList [ ( "dg-detail-tab dg-flat-button", True ), ( "is-active", model.detailTab == target ) ]
                , attribute "role" "tab"
                , attribute "aria-selected" (Ui.boolAttribute (model.detailTab == target))
                , onClick (SelectTab target)
                ]
                (text label
                    :: Ui.maybeList count (\n -> span [ class "dg-detail-tab-count" ] [ text (String.fromInt n) ])
                )
    in
    div [ class "dg-detail-tabs", attribute "role" "tablist" ]
        [ tab OverviewTab "Overview" openCount
        , tab SupportTab "Support material" supportCount
        ]




viewOutcome : Model -> Project -> Html Msg
viewOutcome model project =
    let
        outcome =
            Maybe.map .desiredOutcome model.detail |> Maybe.withDefault ""
    in
    section [ class "dg-detail-section dg-project-outcome-panel" ]
        [ -- Why before what, as in planning and in the note.
          case Maybe.map .purpose model.detail of
            Just purpose ->
                if String.isEmpty purpose then
                    text ""

                else
                    div [ class "dg-project-purpose" ]
                        [ h3 [ class "dg-detail-eyebrow" ] [ text "Purpose" ]
                        , markdownView purpose project.file.path
                        ]

            Nothing ->
                text ""
        , div [ class "dg-detail-section-heading" ]
            [ h3 [ class "dg-detail-eyebrow" ] [ text "Desired outcome" ]
            , if model.outcomeEditing then
                text ""

              else
                div [ class "dg-detail-section-actions" ]
                    [ button [ onClick BeginOutcome ]
                        [ text
                            (if String.isEmpty outcome then
                                "Write outcome"

                             else
                                "Edit"
                            )
                        ]
                    ]
            ]
        , if model.detail == Nothing then
            span [ class "dg-muted" ] [ text "Loading…" ]

          else if model.outcomeEditing then
            outcomeEditor model

          else if String.isEmpty outcome then
            div [ class "dg-detail-empty" ] [ text "No desired outcome written yet. “Plan…” walks through purpose, outcome and ideas." ]

          else
            markdownView outcome project.file.path
        , completeOnPage model project
        ]


outcomeEditor : Model -> Html Msg
outcomeEditor model =
    div [ class "dg-outcome-edit" ]
        [ textarea
            [ class "dg-outcome-input"
            , value model.outcomeDraft
            , rows 5
            , placeholder ("What will be true when this Project is complete? (" ++ saveChord model ++ " to save)")
            , onInput OutcomeChanged
            , Ui.onModEnter SaveOutcome
            ]
            []
        , div [ class "dg-outcome-edit-actions" ]
            [ button [ onClick CancelOutcome ] [ text "Cancel" ]
            , button [ class "mod-cta", onClick SaveOutcome ] [ text "Save outcome" ]
            ]
        ]


saveChord : Model -> String
saveChord model =
    if model.isMac then
        "⌘+Enter"

    else
        "Ctrl+Enter"


{-| The steps a plan has for later, in order. Once the Project has no Next Action of its own left, the first
is offered as the next one; until then they stay off the board.
-}
viewPlanSteps : Model -> Project -> Html Msg
viewPlanSteps model project =
    let
        steps =
            plannedSteps model project

        due =
            not (List.any (\action -> action.status == ActionStatus.Next) (projectActions model project))

        viewStep index step =
            div [ class "dg-plan-idea" ]
                [ span [ class "dg-plan-idea-text" ] [ text step.text ]
                , div [ class "dg-plan-idea-actions" ]
                    [ button [ classList [ ( "mod-cta", due && index == 0 ) ], onClick (organisePlanned step "action") ]
                        [ text "Make it a Next Action", Ui.srOnly (": " ++ step.text) ]
                    , button [ class "dg-flat-button dg-plan-idea-done", onClick (organisePlanned step "done") ]
                        (Ui.iconLabel "✓" ("Done with " ++ step.text))
                    ]
                ]
    in
    if List.isEmpty steps then
        text ""

    else
        section [ class "dg-detail-section dg-plan-steps" ]
            [ sectionHeading "Later in the plan" (List.length steps) []
            , div [ class "dg-plan-idea-list" ] (List.indexedMap viewStep steps)
            ]


{-| The later steps for a Project itself, in the order of its plan.
-}
plannedSteps : Model -> Project -> List PlanStep
plannedSteps model project =
    Maybe.map .steps model.detail |> Maybe.withDefault [] |> List.filter (\step -> step.projectId == project.id)


{-| A later step becomes an Action through the usual dialog, or is let go; its box is ticked either way.
-}
organisePlanned : PlanStep -> String -> Msg
organisePlanned step as_ =
    Send IgnoreReply (Command.OrganiseIdea { projectId = step.projectId, path = step.path, text = step.text, as_ = as_ })


{-| What a sub-project's plan has next, shown once nothing in it is under way.
-}
plannedNext : Model -> Project -> Maybe PlanStep
plannedNext model project =
    if (projectMeta project.id model).actionIssue /= Nothing && List.isEmpty (treeOpenActions model project) then
        List.head (plannedSteps model project)

    else
        Nothing


viewPlannedNext : PlanStep -> Html Msg
viewPlannedNext step =
    div [ class "dg-subproject-row-next" ] [ text ("Next in its plan: " ++ step.text) ]


{-| A plan's ideas still to organise: each becomes an Action or a Sub-project through the usual dialog,
goes to Someday, or is ticked off. The rest of organising is this page as it is: order, blockers,
Next Actions.
-}
viewPlanIdeas : Model -> Project -> Html Msg
viewPlanIdeas model project =
    let
        ideas =
            Maybe.map .ideas model.detail |> Maybe.withDefault []

        organise idea as_ =
            Send IgnoreReply (Command.OrganiseIdea { projectId = project.id, path = idea.path, text = idea.text, as_ = as_ })
    in
    if List.isEmpty ideas then
        text ""

    else
        section [ class "dg-detail-section dg-plan-ideas" ]
            [ div [ class "dg-detail-section-heading" ]
                [ h3 [ class "dg-detail-eyebrow" ] [ text "Ideas to organise" ]
                , span [ class "dg-detail-count" ] [ text (String.fromInt (List.length ideas)) ]
                ]
            , div [ class "dg-plan-idea-list" ]
                (List.map
                    (\idea ->
                        div [ class "dg-plan-idea" ]
                            [ span [ class "dg-plan-idea-text" ] [ text idea.text ]
                            , div [ class "dg-plan-idea-actions" ]
                                [ button [ onClick (organise idea "action") ] [ text "Action" ]
                                , button [ onClick (organise idea "subproject") ] [ text "Sub-project" ]
                                , button [ onClick (organise idea "someday") ] [ text "Someday" ]
                                , button [ class "dg-flat-button dg-plan-idea-done", onClick (organise idea "done") ]
                                    (Ui.iconLabel "✓" ("Done with " ++ idea.text))
                                ]
                            ]
                    )
                    ideas
                )
            ]


{-| The open Actions of the whole tree (the Project and its Active sub-projects), in focus first,
each from a sub-project naming it. Completed Actions stay the Project's own.
-}
viewActionsSection : Model -> Project -> List Action -> Html Msg
viewActionsSection model project completedActions =
    let
        tree =
            treeOpenActions model project

        today =
            model.snapshot.today

        inTree =
            { today = today, place = "open", projectName = subprojectPath model project, showStatus = True }
    in
    div []
        [ section [ class "dg-detail-section dg-project-actions-panel" ]
            [ div [ class "dg-detail-section-heading" ]
                [ h3 [ class "dg-detail-eyebrow" ] [ text "Open Actions" ]
                , div [ class "dg-detail-section-actions" ]
                    [ span [ class "dg-detail-count" ] [ text (String.fromInt (List.length tree)) ]
                    , button [ onClick (Send IgnoreReply (Command.ImportActionsModal project.id)) ] [ text "Import…" ]
                    , button [ class "mod-cta", onClick (Send IgnoreReply (Command.NewActionModal (Just project.id))) ] [ text "New Action" ]
                    ]
                ]
            , viewActionRows inTree "No Actions." tree
            ]
        , if List.isEmpty completedActions then
            text ""

          else
            section [ class "dg-detail-section dg-completed-actions-panel" ]
                [ button [ class "dg-disclosure dg-flat-button", onClick ToggleCompleted ]
                    [ span [] [ text (disclosure model.showCompleted ++ " Completed Actions") ]
                    , span [ class "dg-detail-count" ] [ text (String.fromInt (List.length completedActions)) ]
                    ]
                , if model.showCompleted then
                    viewActionRows { today = today, place = "done", projectName = always Nothing, showStatus = True } "No Actions." completedActions

                  else
                    text ""
                ]
        ]


{-| Where below the page's Project an Action is: nothing for its own, else the titles of the
sub-projects down to the Action's (`[ "Child", "Grandchild" ]`).
-}
subprojectPath : Model -> Project -> Action -> Maybe (List Project)
subprojectPath model root action =
    let
        climb projectId path =
            if projectId == root.id then
                path

            else
                case Data.findProject projectId model.snapshot.projects of
                    Just project ->
                        case project.parentProjectId of
                            Just parentId ->
                                climb parentId (project :: path)

                            Nothing ->
                                project :: path

                    Nothing ->
                        path
    in
    case action.projectId |> Maybe.map (\projectId -> climb projectId []) of
        Just ((_ :: _) as path) ->
            Just path

        _ ->
            Nothing


{-| The Active sub-projects right below a Project, in their order. -}
activeChildren : Model -> Project -> List Project
activeChildren model project =
    model.snapshot.projects
        |> List.filter (\child -> child.parentProjectId == Just project.id && child.status == ProjectStatus.Active)
        |> List.sortWith Hierarchy.compareByOrder


{-| The open Actions of a Project and of every Active sub-project below it, through Active ones only
(as for a Sitting on it), in focus first: what "Open Actions" shows.
-}
treeOpenActions : Model -> Project -> List Action
treeOpenActions model project =
    let
        ids =
            activeTreeIds model project

        open =
            List.filter
                (\action ->
                    ActionStatus.isOpen action.status
                        && (Maybe.map (\projectId -> Set.member projectId ids) action.projectId |> Maybe.withDefault False)
                )
                model.snapshot.actions
    in
    Data.focusFirst open


{-| How far the tree's Actions have come: a ring that fills as open Actions are done (it eases to the
new share; no motion when the system asks for less), with the count beside it, so it never reads by
colour alone. Cancelled Actions don't count either way. Hidden while the tree has no Actions.
-}
progressRing : Model -> Project -> Html Msg
progressRing model project =
    let
        { done, total } =
            treeProgress model project
    in
    if total == 0 then
        text ""

    else
        span [ class "dg-progress-ring-wrap" ]
            [ span
                [ classList [ ( "dg-progress-ring", True ), ( "is-complete", done == total ) ]
                , Ui.cssVariable "--dg-ring-progress" (String.fromInt (done * 100 // total))
                , attribute "aria-hidden" "true"
                ]
                []
            , span [ class "dg-progress-ring-label" ] [ text (String.fromInt done ++ " of " ++ String.fromInt total ++ " Actions done") ]
            ]


{-| The same share as a bar, for the wide page and its sub-projects' rows.
-}
progressBar : { done : Int, total : Int } -> String -> Html msg
progressBar { done, total } words =
    if total == 0 then
        text ""

    else
        span [ class "dg-progress-bar-wrap" ]
            [ span [ class "dg-progress-bar", Ui.cssVariable "--dg-progress" (String.fromInt (done * 100 // total) ++ "%"), attribute "aria-hidden" "true" ] []
            , span [ class "dg-progress-bar-label" ] [ text (String.fromInt done ++ " of " ++ String.fromInt total ++ words) ]
            ]


{-| How many of the tree's Actions are done, of all but the cancelled ones.
-}
treeProgress : Model -> Project -> { done : Int, total : Int }
treeProgress model project =
    let
        ids =
            activeTreeIds model project

        counted =
            List.filter
                (\action ->
                    action.status
                        /= ActionStatus.Cancelled
                        && (Maybe.map (\projectId -> Set.member projectId ids) action.projectId |> Maybe.withDefault False)
                )
                model.snapshot.actions
    in
    { done = List.length (List.filter (\action -> action.status == ActionStatus.Done) counted), total = List.length counted }


activeTreeIds : Model -> Project -> Set ProjectId
activeTreeIds model project =
    List.foldl (\child ids -> Set.union ids (activeTreeIds model child))
        (Set.singleton project.id)
        (activeChildren model project)


disclosure : Bool -> String
disclosure open =
    if open then
        "▾"

    else
        "▸"


{-| Where a list of Action rows is drawn. `place` keeps row ids unique between the lists on the page;
`projectName` names the Project in a row that isn't the page's own.
-}
type alias RowPlace =
    { today : String
    , place : String
    , projectName : Action -> Maybe (List Project)

    -- Off where a heading above the rows already names their status.
    , showStatus : Bool
    }


viewActionRows : RowPlace -> String -> List Action -> Html Msg
viewActionRows place empty actions =
    if List.isEmpty actions then
        if String.isEmpty empty then
            text ""

        else
            div [ class "dg-detail-empty" ] [ text empty ]

    else
        div [ class "dg-action-rows" ] (List.map (viewActionRow place) actions)


rowDomId : RowPlace -> Action -> String
rowDomId place action =
    "dg-action-row-" ++ place.place ++ "-" ++ action.id


{-| Keys pressed on the row itself; a key on one of its buttons or its checkbox is theirs.
-}
onRowKey : String -> ActionId -> Html.Attribute Msg
onRowKey rowId actionId =
    on "keydown"
        (Decode.at [ "target", "id" ] Decode.string
            |> Decode.andThen
                (\targetId ->
                    if targetId == rowId then
                        Decode.map (RowKey actionId) Ui.keyDecoder

                    else
                        Decode.fail "key on a child of the row"
                )
        )


{-| An Action's title with the links written in it clickable.
-}
titleLinks : Action -> List (Html Msg)
titleLinks action =
    Links.view
        { openUrl = \url -> Send IgnoreReply (Command.OpenLink url)
        , openNote = \link -> Send IgnoreReply (Command.OpenNoteLink link action.file.path)
        }
        action.title


viewActionRow : RowPlace -> Action -> Html Msg
viewActionRow place action =
    let
        done =
            action.status == ActionStatus.Done

        today =
            place.today

        rowId =
            rowDomId place action
    in
    article
        [ classList [ ( "dg-action-row", True ), ( "dg-in-focus", Data.inFocus action ) ]
        , id rowId
        , tabindex 0
        , onRowKey rowId action.id
        ]
        [ Ui.labelled
            ((if done then
                "Reopen "

              else
                "Complete "
             )
                ++ action.title
            )
            (input
                [ class "dg-action-row-checkbox"
                , type_ "checkbox"
                , checked done
                , onCheck (\checkedNow -> Send IgnoreReply (Command.SetActionStatus action.id (completionStatus checkedNow)))
                ]
                []
            )
        , div [ class "dg-action-row-main" ]
            [ div [ class "dg-title-line" ]
                [ span [ class "dg-action-row-title" ] (titleLinks action)
                , Ui.focusBadge (action.focus && not done)
                ]
            , Ui.maybeView (place.projectName action) (\levels -> span [ class "dg-action-row-project" ] (Ui.projectLines levels))
            , div [ class "dg-action-row-meta" ]
                ((if action.status == ActionStatus.Next || not place.showStatus then
                    []

                  else
                    [ span [ class ("dg-action-status dg-action-status-" ++ ActionStatus.key action.status) ]
                        [ text (ActionStatus.label action.status) ]
                    ]
                 )
                    ++ Ui.maybeList action.context (\context -> span [] (Ui.contextLabel context))
                    ++ Ui.maybeList (Data.scheduleText today action) (\schedule -> span [ class "dg-action-schedule" ] [ span [ attribute "aria-hidden" "true" ] [ text "🗓 " ], text schedule ])
                    ++ Ui.maybeList action.mode Mode.badge
                    ++ Ui.maybeList action.energy Energy.badge
                    ++ Ui.maybeList action.estimate Estimate.badge
                    ++ Ui.maybeList action.due (\due -> Ui.dueDate (not done && due < today) ("Due " ++ Date.display due))
                    ++ (if action.status == ActionStatus.Waiting then
                            Ui.maybeList action.waitingSince (\since -> span [] [ text ("Waiting since " ++ Date.display since) ])
                                ++ Ui.maybeList action.delegatedTo (\to -> span [] [ text (Data.delegatedLabel to) ])
                                ++ Ui.maybeList action.followUp (Ui.followUp today)

                        else
                            []
                       )
                    ++ Ui.maybeList (Ui.openFor { suggest = False } action) (\age -> span [] [ text age ])
                )
            ]
        , div [ class "dg-action-row-actions" ]
            [ if done then
                text ""

              else
                button
                    [ class "dg-action-row-edit dg-action-row-extra dg-flat-button"
                    , onClick (Send IgnoreReply (Command.SetActionFocus action.id (not action.focus)))
                    ]
                    [ text
                        (if action.focus then
                            "Unfocus"

                         else
                            "Focus"
                        )
                    ]
            , button [ class "dg-action-row-edit dg-flat-button", onClick (Send IgnoreReply (Command.EditActionModal action.id)) ] [ text "Edit" ]
            , button
                [ class "dg-icon-button dg-action-row-extra dg-flat-button"
                , Ui.onPointer (\x y -> Send IgnoreReply (actionRowMenu x y action))
                ]
                (Ui.iconLabel "•••" ("Actions for " ++ action.title))
            ]
        ]


{-| What an Action row needs now and then, so Focus and Edit stand alone beside it.
-}
actionRowMenu : Float -> Float -> Action -> Command
actionRowMenu x y action =
    Command.ShowMenu x
        y
        ((if action.status == ActionStatus.Done then
            []

          else
            [ MenuItem "Delegate by email…" (Command.DelegateActionByEmail action.id)
            , -- As on the Action Board, the host decides whether it is there and what it says.
              MenuItem "Delegate to agent…" (Command.DelegateActionToAgent action.id)
            , MenuSeparator
            ]
         )
            ++ [ MenuItem "Delete" (Command.TrashAction action.id) ]
        )


completionStatus : Bool -> ActionStatus.ActionStatus
completionStatus done =
    if done then
        ActionStatus.Done

    else
        ActionStatus.Next


viewSubprojects : Model -> Project -> Html Msg
viewSubprojects model project =
    let
        children =
            List.filter (\child -> child.parentProjectId == Just project.id) model.snapshot.projects
                |> List.sortWith Hierarchy.compareByOrder

        tags =
            children |> List.concatMap .tags |> Ui.uniqueSorted

        visible =
            if Set.isEmpty model.tagFilters then
                children

            else
                List.filter (\child -> Set.toList model.tagFilters |> List.all (\tag -> List.member tag child.tags)) children

        primary =
            List.filter (\child -> List.member child.status [ ProjectStatus.Active, ProjectStatus.Backlog ]) visible

        secondary =
            List.filter (\child -> List.member child.status secondaryStatuses) visible
    in
    section [ class "dg-detail-section dg-subprojects-panel" ]
        [ div [ class "dg-detail-section-heading" ]
            [ h3 [ class "dg-detail-eyebrow" ] [ text "Sub-projects" ]
            , div [ class "dg-detail-section-actions" ]
                [ span [ class "dg-detail-count" ]
                    [ text
                        (String.fromInt (List.length visible)
                            ++ (if List.length visible /= List.length children then
                                    "/" ++ String.fromInt (List.length children)

                                else
                                    ""
                               )
                        )
                    ]
                , button [ onClick (Send IgnoreReply (Command.ImportSubprojectsModal project.id)) ] [ text "Import…" ]
                ]
            ]
        , if List.isEmpty tags then
            text ""

          else
            tagToolbar model tags
        , div [ class "dg-subproject-columns dg-subproject-columns-primary" ]
            (List.map (viewSubprojectColumn model project primary) [ ProjectStatus.Active, ProjectStatus.Backlog ])
        , let
            opened =
                List.filter (\status -> Set.member (ProjectStatus.key status) model.openSecondary) secondaryStatuses
          in
          -- One block per status: its toggle and count, with its column right below once opened.
          div [ class "dg-subproject-secondary" ]
            (List.map
                (\status ->
                    let
                        open =
                            List.member status opened
                    in
                    div [ classList [ ( "dg-subproject-secondary-block", True ), ( "is-open", open ) ] ]
                        [ button
                            [ classList [ ( "dg-disclosure dg-subproject-secondary-toggle dg-flat-button", True ), ( "is-open", open ) ]
                            , attribute "aria-expanded" (Ui.boolAttribute open)
                            , onClick (ToggleSecondary status)
                            ]
                            [ span [] [ text (disclosure open ++ " " ++ ProjectStatus.label status) ]
                            , span [ class "dg-detail-count" ]
                                [ text (String.fromInt (List.length (List.filter (\child -> child.status == status) secondary))) ]
                            ]
                        , if open then
                            viewSubprojectColumn model project secondary status

                          else
                            text ""
                        ]
                )
                secondaryStatuses
            )
        ]


tagToolbar : Model -> List String -> Html Msg
tagToolbar model tags =
    div [ class "dg-subproject-toolbar" ]
        (span [] [ text "Filter by tag" ]
            :: List.map
                (\tag ->
                    button [ classList [ ( "is-active", Set.member tag model.tagFilters ) ], onClick (ToggleTag tag) ]
                        [ text ("#" ++ tag) ]
                )
                tags
            ++ (if Set.isEmpty model.tagFilters then
                    []

                else
                    [ button [ onClick ClearTags ] [ text "Clear" ] ]
               )
        )


secondaryStatuses : List ProjectStatus
secondaryStatuses =
    [ ProjectStatus.Someday, ProjectStatus.Completed, ProjectStatus.Cancelled ]


viewSubprojectColumn : Model -> Project -> List Project -> ProjectStatus -> Html Msg
viewSubprojectColumn model parent projects status =
    let
        items =
            List.filter (\project -> project.status == status) projects
    in
    div
        [ class "dg-subproject-column"
        , attribute "data-subproject-column" (ProjectStatus.key status)
        , Ui.preventDefaultOn "dragover" (DragOverSubproject status Nothing)
        , on "drop" (Decode.succeed (DropSubproject status Nothing))
        ]
        [ header [] [ strong [] [ text (ProjectStatus.label status) ], span [] [ text (String.fromInt (List.length items)) ] ]
        , if List.member status [ ProjectStatus.Active, ProjectStatus.Backlog ] then
            -- Each column creates sub-projects in its own status, so no move is needed afterwards.
            button
                [ class "dg-subproject-add"
                , onClick (Send IgnoreReply (Command.NewProjectModal (Just parent.id) status))
                ]
                (Ui.iconLabel "+ New sub-project" ("New " ++ ProjectStatus.label status ++ " sub-project"))

          else
            text ""
        , div [ class "dg-subproject-list" ]
            (List.map (viewSubprojectCard model) items
                ++ (if model.subprojectDropTarget == Just { status = status, beforeId = Nothing } then
                        [ div [ class "dg-subproject-drop-line", attribute "aria-hidden" "true" ] [] ]

                    else
                        []
                   )
                ++ (if List.isEmpty items then
                        [ div [ class "dg-subproject-empty" ] [ text ("No " ++ String.toLower (ProjectStatus.label status) ++ " sub-projects.") ] ]

                    else
                        []
                   )
            )
        ]


viewSubprojectCard : Model -> Project -> Html Msg
viewSubprojectCard model project =
    let
        meta =
            projectMeta project.id model
    in
    article (subprojectAttributes model project)
        [ div [ class "dg-subproject-card-heading" ]
            [ subprojectCheckbox project
            , button [ class "dg-subproject-title dg-flat-button", onClick (SelectProject project.id) ] [ text project.title ]
            , subprojectMenuButton model project
            ]
        , if List.isEmpty project.tags then
            text ""

          else
            div [ class "dg-project-tags" ] (List.map viewTag project.tags)
        , blockedBy meta.blockers
        , Ui.maybeView meta.actionIssue (\issue -> div [ class "dg-project-health" ] [ text issue ])
        , Ui.maybeView (plannedNext model project)
            (\step ->
                div [ class "dg-subproject-planned" ]
                    [ viewPlannedNext step
                    , button [ onClick (organisePlanned step "action") ] (Ui.iconLabel "Add Action" ("Make it a Next Action: " ++ step.text))
                    ]
            )
        , if onlyWaiting model project then
            div [] [ waitingOnlyBadge ]

          else
            text ""
        ]


{-| What makes a sub-project's card or row draggable, and a place to drop another before.
-}
subprojectAttributes : Model -> Project -> List (Html.Attribute Msg)
subprojectAttributes model project =
    let
        meta =
            projectMeta project.id model
    in
    [ classList
        [ ( "dg-subproject-card", True )
        , ( "is-blocked", not (List.isEmpty meta.blockers) )
        , ( "has-issue", meta.actionIssue /= Nothing )
        , ( "is-drop-before", model.subprojectDropTarget == Just { status = project.status, beforeId = Just project.id } )
        ]
    , draggable "true"
    , on "dragstart" (Decode.succeed (DragStarted project.id))
    , on "dragend" (Decode.succeed DragEnded)
    , Html.Events.custom "dragover"
        (Decode.succeed
            { message = DragOverSubproject project.status (Just project.id)
            , stopPropagation = True
            , preventDefault = True
            }
        )
    , Html.Events.custom "drop"
        (Decode.succeed { message = DropSubproject project.status (Just project.id), stopPropagation = True, preventDefault = True })
    ]


subprojectCheckbox : Project -> Html Msg
subprojectCheckbox project =
    Ui.labelled
        ((if project.status == ProjectStatus.Completed then
            "Reopen "

          else
            "Mark completed: "
         )
            ++ project.title
        )
        (input
            [ type_ "checkbox"
            , class "dg-subproject-done"
            , checked (project.status == ProjectStatus.Completed)
            , onCheck (ToggleSubprojectDone project.id)
            ]
            []
        )


subprojectMenuButton : Model -> Project -> Html Msg
subprojectMenuButton model project =
    button
        [ class "dg-icon-button dg-flat-button"
        , Ui.onPointer (\x y -> Send IgnoreReply (subprojectMenu x y model project))
        ]
        (Ui.iconLabel "•••" ("Actions for " ++ project.title))


viewDiary : Model -> Html Msg
viewDiary model =
    let
        entries =
            Maybe.map .diary model.detail |> Maybe.withDefault []
    in
    section [ class "dg-detail-section dg-project-diary-panel" ]
        [ div [ class "dg-detail-section-heading" ]
            [ h3 [ class "dg-detail-eyebrow" ] [ text "Diary" ]
            , span [ class "dg-detail-count" ] [ text (String.fromInt (List.length entries)) ]
            ]
        , div [ class "dg-diary-add" ]
            [ textarea
                [ value model.diaryDraft
                , rows 3
                , placeholder ("Observation or decision… (" ++ saveChord model ++ " to add)")
                , onInput DiaryChanged
                , Ui.onModEnter AddDiaryEntry
                ]
                []
            , button [ class "mod-cta", disabled (String.isEmpty (String.trim model.diaryDraft)), onClick AddDiaryEntry ] [ text "Add entry" ]
            ]
        , diaryEntries model diaryPreview
        ]


diaryEntries : Model -> Int -> Html Msg
diaryEntries model preview =
    let
        entries =
            Maybe.map .diary model.detail |> Maybe.withDefault []
    in
    div []
        [ div [ class "dg-diary-list" ]
            (if model.detail == Nothing then
                [ span [ class "dg-muted" ] [ text "Loading…" ] ]

             else if List.isEmpty entries then
                [ span [ class "dg-muted" ] [ text "No entries yet." ] ]

             else
                List.map (\entry -> div [] [ span [] [ text (Date.display entry.timestamp) ], p [] [ text entry.body ] ])
                    (if model.showAllDiary then
                        entries

                     else
                        List.take preview entries
                    )
            )
        , if List.length entries > preview then
            button [ class "dg-disclosure dg-diary-more dg-flat-button", onClick ToggleAllDiary ]
                [ text
                    (if model.showAllDiary then
                        "Show latest " ++ String.fromInt preview

                     else
                        "Show all " ++ String.fromInt (List.length entries) ++ " entries"
                    )
                ]

          else
            text ""
        ]


{-| Entries the diary shows before it is expanded, so a long one does not push
the files far down.
-}
diaryPreview : Int
diaryPreview =
    5


markdownView : String -> String -> Html Msg
markdownView markdown sourcePath =
    node "dg-markdown"
        [ class "dg-outcome markdown-rendered"
        , attribute "data-markdown" markdown
        , attribute "data-source-path" sourcePath
        ]
        []


dragOver : Html.Attribute Msg
dragOver =
    Ui.preventDefaultOn "dragover" DragOver



-- MENUS


projectMenu : Float -> Float -> Model -> Project -> Command
projectMenu x y model project =
    Command.ShowMenu x
        y
        (statusEntries project (\status -> Command.SetProjectStatus project.id status)
            ++ focusEntry project
            ++ areaEntries model project
            ++ (if project.parentProjectId == Nothing then
                    rankEntries model project

                else
                    []
               )
            ++ [ MenuSeparator
               , MenuItem "Start Sitting…" (Command.OpenSitting project.id)
               ]
            ++ delegateEntry model project
            ++ [ MenuItem "New Action…" (Command.NewActionModal (Just project.id))
               , MenuItem "New sub-project…" (Command.NewProjectModal (Just project.id) ProjectStatus.Active)
               , MenuItem "Plan Project…" (Command.PlanProject project.id)
               , MenuItem "Chat about Project…" (Command.ChatAboutProject project.id)
               , MenuItem "Export for reading…" (Command.ExportProject project.id)
               , MenuItem "Open note" (Command.OpenFile project.file.path)
               , MenuItem "Edit…" (Command.EditProjectModal project.id)
               , MenuSeparator
               , MenuItem "Delete Project…" (Command.TrashProject project.id)
               ]
        )


focusEntry : Project -> List MenuEntry
focusEntry project =
    if project.status == ProjectStatus.Active then
        [ MenuItem
            (if project.focus then
                "Take out of focus"

             else
                "★ Put in focus"
            )
            (Command.SetProjectFocus project.id (not project.focus))
        ]

    else
        []


{-| The star on a Project's page, beside its title.
-}
focusToggle : Project -> Html Msg
focusToggle project =
    if project.status == ProjectStatus.Active then
        button
            [ classList [ ( "dg-focus-toggle dg-flat-button", True ), ( "is-in-focus", project.focus ) ]
            , onClick (Send IgnoreReply (Command.SetProjectFocus project.id (not project.focus)))
            ]
            (if project.focus then
                [ text "★ In focus", Ui.srOnly ". Take out of focus" ]

             else
                [ text "☆ Focus" ]
            )

    else
        text ""


{-| Moves a Project into any area another Project already uses; new areas are
typed in the edit modal.
-}
areaEntries : Model -> Project -> List MenuEntry
areaEntries model project =
    let
        current =
            Data.projectArea project

        entry label area =
            MenuItem
                ((if current == area then
                    "✓ "

                  else
                    ""
                 )
                    ++ label
                )
                (Command.SetProjectArea project.id (Maybe.withDefault "" area))
    in
    case ( project.parentProjectId, Data.areas model.snapshot.projects ) of
        -- Sub-projects share their top-level Project's area.
        ( Just _, _ ) ->
            []

        ( Nothing, [] ) ->
            []

        ( Nothing, areas ) ->
            [ MenuSubmenu ("Area: " ++ Maybe.withDefault "none" current)
                (List.map (\area -> entry area (Just area)) areas ++ [ entry "No area" Nothing ])
            ]


{-| Move up and Move down among the Projects sharing this one's parent and status,
the keyboard-friendly twin of dragging a card.
-}
rankEntries : Model -> Project -> List MenuEntry
rankEntries model project =
    let
        siblings =
            model.snapshot.projects
                |> List.filter (\candidate -> candidate.parentProjectId == project.parentProjectId && candidate.status == project.status)
                |> List.sortWith Hierarchy.compareByOrder
    in
    case indexOf project.id siblings of
        Nothing ->
            []

        Just position ->
            Ui.maybeList (itemAt (position - 1) siblings)
                (\before -> MenuItem "Move up" (Command.MoveSubproject project.id project.status (Just before.id)))
                ++ (if position < List.length siblings - 1 then
                        [ MenuItem "Move down"
                            (Command.MoveSubproject project.id project.status (itemAt (position + 2) siblings |> Maybe.map .id))
                        ]

                    else
                        []
                   )


subprojectMenu : Float -> Float -> Model -> Project -> Command
subprojectMenu x y model project =
    Command.ShowMenu x
        y
        (statusEntries project (\status -> Command.MoveSubproject project.id status Nothing)
            ++ focusEntry project
            ++ rankEntries model project
            ++ [ MenuSeparator
               , MenuItem "Blocked by…" (Command.ProjectDependenciesModal project.id)
               , MenuItem "Edit…" (Command.EditProjectModal project.id)
               , MenuItem "Plan Project…" (Command.PlanProject project.id)
               , MenuItem "Chat about Project…" (Command.ChatAboutProject project.id)
               , MenuItem "Export for reading…" (Command.ExportProject project.id)
               , MenuItem "Open note" (Command.OpenFile project.file.path)
               , MenuItem "Start Sitting…" (Command.OpenSitting project.id)
               ]
            ++ delegateEntry model project
            ++ [ MenuItem "New Action…" (Command.NewActionModal (Just project.id))
               , MenuItem "New sub-project…" (Command.NewProjectModal (Just project.id) ProjectStatus.Active)
               , MenuSeparator
               , MenuItem "Delete Project…" (Command.TrashProject project.id)
               ]
        )


delegateEntry : Model -> Project -> List MenuEntry
delegateEntry model project =
    if model.agent.available || model.agent.handoff then
        [ MenuItem "Delegate to agent…" (Command.DelegateProject project.id) ]

    else
        []


statusEntries : Project -> (ProjectStatus -> Command) -> List MenuEntry
statusEntries project toCommand =
    [ MenuSubmenu ("Status: " ++ ProjectStatus.label project.status)
        (List.map
            (\status ->
                MenuItem
                    ((if project.status == status then
                        "✓ "

                      else
                        ""
                     )
                        ++ ProjectStatus.label status
                    )
                    (toCommand status)
            )
            ProjectStatus.board
        )
    ]



-- QUERIES


{-| Project trees with an issue among these Projects: a top-level Project's issue covers its
whole tree, so a stuck sub-project counts once, through the Project at its top, whether
sub-projects are shown or not. `projectsWithIssues` in `attention.ts` counts the same way for
the Inbox.
-}
issueCount : Model -> List Project -> Int
issueCount model projects =
    let
        topLevel project =
            case project.parentProjectId of
                Just parentId ->
                    Data.findProject parentId model.snapshot.projects == Nothing

                Nothing ->
                    True
    in
    projects
        |> List.filter (\project -> topLevel project && (projectMeta project.id model).actionIssue /= Nothing)
        |> List.length


visibleProjects : Model -> List Project
visibleProjects model =
    let
        known =
            Hierarchy.paths model.snapshot.projects

        matches project =
            let
                meta =
                    projectMeta project.id model
            in
            Ui.matches model.search [ project.title, meta.breadcrumb, Maybe.withDefault "" (Hierarchy.pathOf known project).area ]
                && (not model.issuesOnly || meta.actionIssue /= Nothing)
                && (model.showSubprojects || project.parentProjectId == Nothing || project.focus)
                && List.member project.status model.visibleColumns
    in
    model.snapshot.projects
        |> List.filter matches
        |> List.map (\project -> ( project, String.toLower (projectMeta project.id model).breadcrumb ))
        |> List.sortBy Tuple.second
        |> List.map Tuple.first


{-| Someday/Maybe Projects still waiting for a decision today: the ones never
reviewed first, then the longest since their last review.
-}
somedayQueue : Model -> List Project
somedayQueue model =
    model.snapshot.projects
        |> List.filter (\project -> project.status == ProjectStatus.Someday && project.reviewed /= Just model.snapshot.today)
        |> List.sortBy (\project -> ( Maybe.withDefault "" project.reviewed, String.toLower (projectMeta project.id model).breadcrumb ))


focusFirst : List Project -> List Project
focusFirst projects =
    List.partition .focus projects |> (\( inFocus, rest ) -> inFocus ++ rest)


{-| Those in focus, then top-level Projects in their ranked order, then any sub-projects shown
alongside them, which keep the board's usual order.
-}
ranked : List Project -> List Project
ranked projects =
    let
        ( topLevel, nested ) =
            List.partition (\project -> project.parentProjectId == Nothing) projects
    in
    List.sortWith Hierarchy.compareByOrder topLevel
        ++ nested
        |> focusFirst


isTopLevel : Model -> ProjectId -> Bool
isTopLevel model projectId =
    Data.findProject projectId model.snapshot.projects
        |> Maybe.map (\project -> project.parentProjectId == Nothing)
        |> Maybe.withDefault False


{-| Whether every open Action in the Project's tree is Waiting: it is moving, but
nothing in it is yours to do until someone answers. Finished Projects don't count.
-}
onlyWaiting : Model -> Project -> Bool
onlyWaiting model project =
    let
        tree =
            Set.insert project.id (Hierarchy.descendantIds project.id model.snapshot.projects)

        open =
            model.snapshot.actions
                |> List.filter
                    (\action ->
                        ActionStatus.isOpen action.status
                            && (Maybe.map (\projectId -> Set.member projectId tree) action.projectId |> Maybe.withDefault False)
                    )
    in
    ProjectStatus.isOpen project.status
        && not (List.isEmpty open)
        && List.all (\action -> action.status == ActionStatus.Waiting) open


{-| The open Projects this one waits for, by name when there is just one.
-}
blockedBy : List String -> Html msg
blockedBy blockers =
    case blockers of
        [] ->
            text ""

        [ only ] ->
            div [ class "dg-subproject-blocked" ] [ text ("Blocked by " ++ only) ]

        _ ->
            div [ class "dg-subproject-blocked" ] [ text ("Blocked by " ++ String.fromInt (List.length blockers) ++ " Projects") ]


{-| The Next Action a card names: one in focus or the step its Project in focus brings first, then the one due soonest, then the oldest.
-}
nextAction : List Action -> Maybe Action
nextAction actions =
    actions
        |> List.filter (\action -> action.status == ActionStatus.Next)
        |> List.sortBy (\action -> ( Maybe.withDefault "9999" action.due, action.created, action.title ))
        |> Data.focusFirst
        |> List.head


waitingOnlyBadge : Html msg
waitingOnlyBadge =
    span [ class "dg-waiting-only" ] [ text "⏳ Only Waiting Actions" ]


projectActions : Model -> Project -> List Action
projectActions model project =
    List.filter (\action -> action.projectId == Just project.id) model.snapshot.actions


projectMeta : ProjectId -> Model -> ProjectMeta
projectMeta projectId model =
    Dict.get projectId model.meta
        |> Maybe.withDefault
            { id = projectId
            , breadcrumb = ""
            , activeSubprojects = 0
            , supportFiles = 0
            , imageUrl = ""
            , actionIssue = Nothing
            , blockers = []
            , created = ""
            , missingOutcome = False
            , issueProjectId = Nothing
            , linear = Nothing
            , canLinkLinear = False
            }


toggleSet : comparable -> Set comparable -> Set comparable
toggleSet item items =
    if Set.member item items then
        Set.remove item items

    else
        Set.insert item items


indexOf : ProjectId -> List Project -> Maybe Int
indexOf projectId projects =
    projects
        |> List.indexedMap Tuple.pair
        |> List.filter (\( _, project ) -> project.id == projectId)
        |> List.head
        |> Maybe.map Tuple.first


itemAt : Int -> List a -> Maybe a
itemAt index items =
    if index < 0 then
        Nothing

    else
        List.drop index items |> List.head



-- DECODING


flagsDecoder : Decoder Flags
flagsDecoder =
    Decode.map5 Flags
        (Decode.field "snapshot" Data.snapshotDecoder)
        (Decode.field "projectMeta" (Decode.list projectMetaDecoder))
        (Decode.field "initialProjectId" (Decode.maybe Decode.string))
        (Decode.field "isMac" Decode.bool)
        (Decode.oneOf [ Decode.field "isPhone" Decode.bool, Decode.succeed False ])


agentDecoder : Decoder AgentState
agentDecoder =
    Decode.map5 AgentState
        (Decode.field "available" Decode.bool)
        (Decode.field "handoff" Decode.bool)
        (Decode.field "creatingImages" (Decode.list Decode.string))
        (Decode.field "runs" (Decode.list agentRunDecoder))
        (Decode.field "costs"
            (Decode.list
                (Decode.map3 (\projectId own tree -> ( projectId, { own = own, tree = tree } ))
                    (Decode.field "projectId" Decode.string)
                    (Decode.field "own" Decode.float)
                    (Decode.field "tree" Decode.float)
                )
                |> Decode.map Dict.fromList
            )
        )


agentRunDecoder : Decoder AgentRun
agentRunDecoder =
    Decode.succeed AgentRun
        |> andMap (Decode.field "id" Decode.string)
        |> andMap (Decode.field "projectId" Decode.string)
        |> andMap (Decode.field "createdAt" Decode.string)
        |> andMap (Decode.field "status" Decode.string)
        |> andMap (Decode.field "statusText" Decode.string)
        |> andMap (Decode.field "costUsd" (Decode.nullable Decode.float))
        |> andMap (Decode.field "budgetUsd" Decode.float)
        |> andMap (Decode.field "runtime" Decode.string)
        |> andMap (Decode.field "harness" Decode.string)
        |> andMap (Decode.field "model" Decode.string)
        |> andMap (Decode.field "offline" Decode.bool)
        |> andMap (Decode.field "wholeVault" Decode.bool)
        |> andMap (Decode.field "reportPath" Decode.string)
        |> andMap (Decode.field "canUpdate" Decode.bool)
        |> andMap
            (Decode.field "questions"
                (Decode.list
                    (Decode.map3 AgentQuestion
                        (Decode.field "id" Decode.string)
                        (Decode.field "question" Decode.string)
                        (Decode.field "askedAt" Decode.string)
                    )
                )
            )
        |> andMap
            (Decode.field "activity"
                (Decode.list
                    (Decode.map3 AgentActivity
                        (Decode.field "at" Decode.string)
                        (Decode.field "kind" Decode.string)
                        (Decode.field "text" Decode.string)
                    )
                )
            )
        |> andMap (Decode.field "repository" Decode.string)
        |> andMap (Decode.field "branch" Decode.string)
        |> andMap (Decode.field "pullRequestUrl" Decode.string)
        |> andMap (Decode.field "previewUrl" Decode.string)


andMap : Decoder a -> Decoder (a -> b) -> Decoder b
andMap =
    Decode.map2 (|>)


projectMetaDecoder : Decoder ProjectMeta
projectMetaDecoder =
    Decode.map8 ProjectMeta
        (Decode.field "id" Decode.string)
        (Decode.field "breadcrumb" Decode.string)
        (Decode.field "activeSubprojects" Decode.int)
        (Decode.field "supportFiles" Decode.int)
        (Decode.field "imageUrl" Decode.string)
        (Decode.field "actionIssue" (Decode.maybe Decode.string))
        (Decode.field "blockers" (Decode.list Decode.string))
        (Decode.oneOf [ Decode.field "created" Decode.string, Decode.succeed "" ])
        |> andMap (Decode.oneOf [ Decode.field "missingOutcome" Decode.bool, Decode.succeed False ])
        |> andMap (Decode.maybe (Decode.field "issueProjectId" Decode.string))
        |> andMap (Decode.maybe (Decode.field "linear" linearDecoder))
        |> andMap (Decode.oneOf [ Decode.field "canLinkLinear" Decode.bool, Decode.succeed False ])


linearDecoder : Decoder LinearIssue
linearDecoder =
    Decode.map5 LinearIssue
        (Decode.field "identifier" Decode.string)
        (Decode.field "url" Decode.string)
        (Decode.field "state" Decode.string)
        (Decode.field "icon" (Decode.nullable linearIconDecoder))
        (Decode.field "facts" (Decode.list Decode.string))


linearIconDecoder : Decoder LinearIcon
linearIconDecoder =
    Decode.map3 LinearIcon
        (Decode.field "kind" Decode.string)
        (Decode.field "color" Decode.string)
        (Decode.field "part" Decode.int)


diaryDecoder : Decoder DiaryEntry
diaryDecoder =
    Decode.map2 DiaryEntry
        (Decode.oneOf [ Decode.field "timestamp" Decode.string, Decode.succeed "" ])
        (Decode.field "text" Decode.string)


projectDetailDecoder : Decoder ProjectDetail
projectDetailDecoder =
    Decode.map7 ProjectDetail
        (Decode.field "projectId" Decode.string)
        (Decode.oneOf [ Decode.field "purpose" Decode.string, Decode.succeed "" ])
        (Decode.oneOf
            [ Decode.field "ideas" (Decode.list (Decode.map2 PlanIdea (Decode.field "path" Decode.string) (Decode.field "text" Decode.string)))
            , Decode.succeed []
            ]
        )
        (Decode.field "desiredOutcome" Decode.string)
        (Decode.field "diary" (Decode.list diaryDecoder))
        Support.materialDecoder
        (Decode.oneOf
            [ Decode.field "steps"
                (Decode.list
                    (Decode.map3 PlanStep
                        (Decode.field "projectId" Decode.string)
                        (Decode.field "path" Decode.string)
                        (Decode.field "text" Decode.string)
                    )
                )
            , Decode.succeed []
            ]
        )


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "snapshot" ->
                        Decode.map SnapshotEvent (Decode.field "snapshot" Data.snapshotDecoder)

                    "project-meta" ->
                        Decode.map ProjectMetaEvent (Decode.field "projectMeta" (Decode.list projectMetaDecoder))

                    "project-detail" ->
                        Decode.map ProjectDetailEvent (Decode.field "detail" projectDetailDecoder)

                    "show-project" ->
                        Decode.map ShowProjectEvent (Decode.field "projectId" (Decode.maybe Decode.string))

                    "focus-list" ->
                        Decode.succeed FocusListEvent

                    "show-issues" ->
                        Decode.succeed ShowIssuesEvent

                    "show-missing-outcomes" ->
                        Decode.succeed ShowMissingOutcomesEvent

                    "agent" ->
                        Decode.map AgentEvent (Decode.field "agent" agentDecoder)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )


emptyModel : String -> Model
emptyModel message =
    { snapshot = Data.empty
    , hostSnapshot = Data.empty
    , pendingMoves = Dict.empty
    , meta = Dict.empty
    , selectedProjectId = Nothing
    , detail = Nothing
    , search = ""
    , issuesOnly = False
    , outcomesOnly = False
    , showSubprojects = False
    , showImages = False
    , columnsBy = ColumnsByStatus
    , sections = NoSections
    , visibleColumns = ProjectStatus.defaultColumns
    , columnsOpen = False
    , selecting = False
    , controlsOpen = False
    , selectedIds = Set.empty
    , showCompleted = False
    , openSecondary = Set.empty
    , detailTab = OverviewTab
    , expandedColumns = []
    , tagFilters = Set.empty
    , tagsOpen = False
    , outcomeEditing = False
    , outcomeDraft = ""
    , diaryDraft = ""
    , showAllDiary = False
    , support = Support.init
    , draggedProject = Nothing
    , subprojectDropTarget = Nothing
    , agent = emptyAgent
    , agentAnswers = Dict.empty
    , requests = Host.noRequests
    , error = Just message
    , isMac = False
    , isPhone = False
    , places = Dict.empty
    , refocus = Nothing
    }
