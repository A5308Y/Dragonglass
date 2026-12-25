module Gtd.Command exposing
    ( ActionChanges
    , CheckInAnswers
    , Command(..)
    , Disposition(..)
    , ImportKind(..)
    , InboxDecision(..)
    , InboxInput
    , MenuEntry(..)
    , NewActionInput
    , NewProjectInput
    , ProjectChanges
    , ProjectPlan
    , ScheduleInput(..)
    , encode
    , noInboxInput
    )

{-| Internal wire representation shared by the surface-specific command modules.

Entry points import `Gtd.Command.ActionBoard`, `Gtd.Command.Projects`, and the
other capability modules instead. Those smaller unions prevent one surface from
constructing a command owned by another while this module keeps JSON encoding in
one place.

-}

import Gtd.ActionStatus as ActionStatus exposing (ActionStatus)
import Gtd.Checklist as Checklist exposing (MarkState)
import Gtd.Energy as Energy exposing (Energy)
import Gtd.Id exposing (ActionId, FeedItemKey, InboxItemId, ProjectId)
import Gtd.ProjectStatus as ProjectStatus exposing (ProjectStatus)
import Gtd.Settings as Settings exposing (SavedView)
import Gtd.SittingOutcome as SittingOutcome exposing (SittingOutcome)
import Json.Encode as Encode


type Command
    = -- Opening host surfaces
      OpenFile String
    | ShowChat String
    | OpenInbox
    | QuickCapture
    | ShowProject ProjectId
    | SetProjectSelection (Maybe ProjectId)
    | Prompt { title : String, placeholder : String }
    | ShowMenu Float Float (List MenuEntry)
      -- Modals the host owns
    | NewActionModal (Maybe ProjectId)
    | NewProjectModal (Maybe ProjectId) ProjectStatus
    | EditActionModal ActionId
    | EditProjectModal ProjectId
    | ImportActionsModal ProjectId
    | ImportSubprojectsModal ProjectId
    | BatchProjectTagsModal (List ProjectId)
    | BatchProjectParentModal (List ProjectId)
    | ProjectDependenciesModal ProjectId
      -- Actions
    | SetActionStatus ActionId ActionStatus
    | SetActionPriorities (List ActionId)
    | SetActionContext ActionId String
    | SetActionMode ActionId String
    | SetActionFocus ActionId Bool
    | ClearFocus
    | LimitReadingList
    | SetFocusOnly Bool
    | SetQuickWins Bool
    | FillInEnergy ActionId Energy
    | FillInMode ActionId String
    | FillInEstimate ActionId Int
    | TrashAction ActionId
    | DelegateActionByEmail ActionId
    | MoveActionToInbox ActionId
    | CreateAction NewActionInput
    | UpdateAction ActionId ActionChanges
    | ScheduleAction ActionId ScheduleInput
    | ConvertActionToSubproject { actionId : ActionId, title : String, parentProjectId : ProjectId }
      -- Projects
    | SetProjectStatus ProjectId ProjectStatus
    | SetProjectFocus ProjectId Bool
    | SetProjectArea ProjectId String
    | MoveSubproject ProjectId ProjectStatus (Maybe ProjectId)
    | TrashProject ProjectId
    | TrashProjects (List ProjectId)
    | CreateProject NewProjectInput
    | UpdateProject ProjectId ProjectChanges
    | AddProjectTags (List ProjectId) (List String)
    | SetProjectsParent (List ProjectId) (Maybe ProjectId)
    | SetProjectBlockers ProjectId (List ProjectId)
      -- Project detail
    | LoadProjectDetail ProjectId
    | SetDesiredOutcome ProjectId String
    | AddDiaryEntry ProjectId String
    | CreateSupportNote ProjectId String
    | CreateSupportGroup ProjectId
    | ShowSupportMenu ProjectId String Float Float
    | ShowSupportGroupMenu ProjectId String Float Float
    | MoveSupportItem ProjectId String String (Maybe String)
    | MoveSupportGroup ProjectId String (Maybe String)
    | SetSupportSort String
    | LinkProjectFile ProjectId
    | AddProjectLink ProjectId String String
    | ReadSupportNote ProjectId String
    | UpdateSupportNote ProjectId String String
    | SaveProjectPreferences
        { columns : List ProjectStatus
        , showImages : Bool
        , columnsBy : Settings.ProjectColumnsBy
        , sections : Settings.ProjectSections
        }
    | ReviewSomedayProject ProjectId String
    | OpenSomedayReview
      -- Agent delegation
    | DelegateProject ProjectId
    | ExportProject ProjectId
    | AnswerAgentQuestion String String String
    | StopAgentRun String
    | RerunAgentRun String
    | UpdateCodeRun String
    | PlanProject String
    | ChatAboutProject String
    | CreateProjectImage ProjectId
    | LinkLinearIssue ProjectId
    | UnlinkLinearIssue ProjectId
    | OrganiseIdea { projectId : String, path : String, text : String, as_ : String }
    | DeleteAgentRun String
      -- Sitting
    | OpenSitting ProjectId
    | StartSitting { projectId : ProjectId, intention : String, focusActionIds : List ActionId, minutes : Int }
    | PauseSitting
    | ResumeSitting
    | FinishSitting (Maybe SittingOutcome) String
    | DiscardSitting
      -- What was written during the running session, kept with it.
    | SetSittingNotes String
      -- A session that wasn't timed; `start` is local `YYYY-MM-DDTHH:MM`.
    | LogSitting { projectId : ProjectId, start : String, minutes : Int, intention : String, outcome : Maybe SittingOutcome, reflection : String }
    | SetSittingSound String
    | RefreshWorkBalance
    | CompleteSittingAction ActionId
    | StartChecklistSitting { path : String, intention : String, minutes : Int }
      -- A session on the Actions in focus, across Projects; `focusActionIds` are the ones picked.
    | StartFocusSitting { intention : String, focusActionIds : List ActionId, minutes : Int }
    | OpenChecklistSitting String
      -- Checklists
    | StartChecklistRun String
    | ShowChecklistRun (Maybe String)
    | OpenChecklistRun String
    | MarkChecklistItem { runId : String, key : String, state : MarkState }
    | FinishChecklistRun String
    | DiscardChecklistRun String
    | CaptureFromChecklist { path : String, text : String }
      -- Chat; an empty path in SendChat starts a new conversation.
    | ChatSignIn
    | OpenChat String
    | NewChat
    | SendChat { path : String, text : String, model : String }
    | RetryChat { path : String, model : String }
    | StopChat
    | SetChatModel String
    | SetChatEffort String
    | AttachChatNote String
    | DetachChatNote { path : String, link : String }
    | MoveChatToProject String
      -- What to do next?
    | CheckIn CheckInAnswers
    | QuickLook { energy : String, available : String, mode : String, contexts : List String }
    | Calm Bool
    | TakeSuggestion { checkInId : String, id : String }
    | DismissSuggestion { checkInId : String, id : String }
    | FinishSuggestion { checkInId : String, id : String }
    | OpenSuggestion String
    | RankAgain
    | NewCheckIn
    | BackToSuggestions
    | OpenFillIn
    | DismissFillIn
      -- Today and Decide
    | Decide { key : String, choice : String, words : String, context : String }
    | PutOffDecision String
    | UndoDecision
    | AnswerPhysicalInbox { empty : Bool, words : String }
    | AddPhotos
    | OpenView String
    | OpenTodaySuggestion String
    | StartActionSitting { actionId : String, minutes : Int }
    | FinishActionSitting Bool
    | OpenContext String
      -- Review
    | LoadReviewProject ProjectId
    | PutOffReview ProjectId
    | LeaveReview
    | OpenOverview
    | FinishOverview
    | ParkProject ProjectId
    | UnparkProject ProjectId
    | CreateReviewAction { title : String, projectId : ProjectId, context : String, mode : String }
    | CompleteProjectReview ProjectId (Maybe String) (List ProjectId)
    | MoveReviewToSomeday ProjectId (Maybe String) (List ProjectId)
      -- Completes a reviewed tree's root Project, after the host's checks; replies whether it did.
    | CompleteReviewProject ProjectId (Maybe String)
      -- Brainstorm
    | SaveBrainstorm ActionId String (Maybe String) (Maybe String)
    | SaveProjectBrainstorm { projectId : String, purpose : String, desiredOutcome : String, ideas : String }
    | SaveStandaloneBrainstorm String String
      -- A whole plan made from a session, for a new Project or an existing one.
    | SavePlan ProjectPlan
    | ShuffleBrainstormWords
      -- Images and a note excerpt from the vault for a session: the Project's when given (empty: none).
    | BrainstormMaterial String
    | FocusBrainstormIdeas Int Int
    | SuggestBrainstormIdeas { topic : String, desiredOutcome : String, ideas : String, offered : List String }
      -- Feeds
    | RefreshFeeds
    | AddFeed
    | OpenSettings
    | KeepFeedItems (List FeedItemKey)
    | ReadFeedItem FeedItemKey Bool
    | DiscardFeedItems (List FeedItemKey)
    | UndoFeedDiscard
    | OpenLink String
    | OpenNoteLink String String
      -- Inbox
    | ReadInboxBody InboxItemId
    | ReadDesiredOutcome ProjectId
    | ShowProjectIssues
    | TrashInboxItem InboxItemId
    | TrashInboxItems (List InboxItemId)
    | OpenMail InboxItemId
    | ReviewPullRequest InboxItemId
    | ReadNewsletter InboxItemId
    | CreateLinearProject InboxItemId
    | ProcessInbox InboxItemId Disposition InboxInput
    | CombineInboxItems (List InboxItemId) Disposition InboxInput
    | ProcessInboxItems InboxInput (List ( InboxItemId, InboxDecision ))
      -- The processing partner's question about one Item, built by the Inbox from what it shows.
    | SuggestProcessing Encode.Value
    | TranscribeInboxItem InboxItemId
    | ReadPhotoText InboxItemId
    | KeepPhotoText InboxItemId String
    | CaptureInboxItem String
      -- Pasted lists
    | ParseImportList ImportKind String
    | ImportActionList (Maybe ProjectId) String
    | ImportSubprojectList ProjectId String
      -- Modal plumbing
    | SubmitPrompt String
    | CloseModal
    | SetActiveSavedView (Maybe String)
    | UpsertSavedView SavedView Bool
    | DeleteSavedView String


type MenuEntry
    = MenuItem String Command
    | MenuSubmenu String (List MenuEntry)
    | MenuSeparator


{-| A check-in's answers: the scales run 1 to 5, `available` is `15m`, `1h`, `2h`, `open`
or `next` (until the next commitment on the calendar), `mode` one of the Actions' modes or empty.
-}
type alias CheckInAnswers =
    { energy : Int
    , tiredness : Int
    , mood : Int
    , stress : Int
    , available : String
    , hungry : Bool
    , thirsty : Bool
    , restless : Bool
    , mode : String
    , contexts : List String
    , note : String
    , away : List String
    }


{-| The dispositions the Inbox processor can reach.
-}
type Disposition
    = CreateNextAction
    | FileAsReference
    | ParkAsSomeday
    | ParkAsBacklog


{-| What one of several Items processed together becomes.
-}
type InboxDecision
    = InboxAction { action : String, context : String }
    | InboxIdea
    | InboxNote
    | InboxDelete


type alias InboxInput =
    { projectId : Maybe ProjectId
    , projectTitle : String
    , desiredOutcome : String
    , nextAction : String
    , status : ActionStatus
    , context : String
    , mode : String
    , waitingSince : String
    , followUp : String
    , energy : Maybe Energy
    , estimate : Maybe Int
    , schedule : Maybe ScheduleInput
    , fileOriginal : Bool
    }


noInboxInput : InboxInput
noInboxInput =
    { projectId = Nothing
    , projectTitle = ""
    , desiredOutcome = ""
    , nextAction = ""
    , status = ActionStatus.Next
    , context = ""
    , mode = ""
    , waitingSince = ""
    , followUp = ""
    , energy = Nothing
    , estimate = Nothing
    , schedule = Nothing
    , fileOriginal = False
    }


{-| What a Scheduled Action reserves, as the editor stated it.

The start of a timed Action is a local wall-clock value; only the host knows the
zone that turns it into the absolute timestamp the file stores.

-}
type ScheduleInput
    = AllDayOn String
    | TimedAt String Int


type alias NewActionInput =
    { title : String
    , status : ActionStatus
    , projectId : Maybe ProjectId
    , context : String
    , mode : String
    , focus : Bool
    , energy : Maybe Energy
    , due : String
    , waitingSince : Maybe String
    , followUp : Maybe String
    , estimate : Maybe Int
    , schedule : Maybe ScheduleInput
    }


type alias ActionChanges =
    { title : String
    , status : ActionStatus
    , projectId : Maybe ProjectId
    , context : String
    , mode : String
    , focus : Bool
    , energy : Maybe Energy
    , estimate : Maybe Int
    , due : String
    , waitingSince : Maybe String
    , followUp : String
    , schedule : Maybe ScheduleInput
    }


type alias NewProjectInput =
    { title : String
    , status : ProjectStatus
    , area : String
    , image : String
    , tags : List String
    , desiredOutcome : String
    , parentProjectId : Maybe ProjectId
    }


type alias ProjectChanges =
    { title : String
    , status : ProjectStatus
    , activateAt : String
    , area : String
    , image : String
    , tags : List String
    , reviewed : String
    , parentProjectId : Maybe ProjectId
    }


{-| Everything a Brainstorm session decided, as the host writes it (`src/domain/project-plan.ts`).
Empty strings stand for a new Project or part, no Action, and a part that starts now.
-}
type alias ProjectPlan =
    { projectId : String
    , title : String
    , purpose : String
    , desiredOutcome : String
    , actionId : String
    , ideas : String
    , next : List { text : String, context : String }
    , later : List String
    , parts :
        List
            { key : String
            , projectId : String
            , title : String
            , after : String
            , next : List { text : String, context : String }
            , later : List String
            }
    , notes : List String
    , someday : List String
    , undecided : List String
    , taken : List { path : String, text : String }
    }


type ImportKind
    = ImportActions
    | ImportSubprojects



-- ENCODING


encode : Command -> Encode.Value
encode command =
    case command of
        OpenFile path ->
            object "open-file" [ ( "path", Encode.string path ) ]

        ShowChat path ->
            object "show-chat" [ ( "path", Encode.string path ) ]

        OpenInbox ->
            object "open-inbox" []

        QuickCapture ->
            object "quick-capture" []

        ShowProject projectId ->
            object "show-project" [ ( "projectId", Encode.string projectId ) ]

        SetProjectSelection maybeId ->
            object "set-project-selection" (maybeIdField "projectId" maybeId)

        Prompt fields ->
            object "prompt"
                [ ( "title", Encode.string fields.title )
                , ( "placeholder", Encode.string fields.placeholder )
                ]

        ShowMenu x y entries ->
            object "show-menu"
                [ ( "x", Encode.float x )
                , ( "y", Encode.float y )
                , ( "entries", Encode.list encodeMenuEntry entries )
                ]

        NewActionModal maybeId ->
            object "create-action" (maybeIdField "projectId" maybeId)

        NewProjectModal maybeId status ->
            object "create-project" (( "status", ProjectStatus.encode status ) :: maybeIdField "parentProjectId" maybeId)

        EditActionModal actionId ->
            object "edit-action" [ ( "actionId", Encode.string actionId ) ]

        EditProjectModal projectId ->
            object "edit-project" [ ( "projectId", Encode.string projectId ) ]

        ImportActionsModal projectId ->
            object "import-actions" [ ( "projectId", Encode.string projectId ) ]

        ImportSubprojectsModal projectId ->
            object "import-subprojects" [ ( "projectId", Encode.string projectId ) ]

        BatchProjectTagsModal projectIds ->
            object "batch-project-tags" [ ( "projectIds", Encode.list Encode.string projectIds ) ]

        BatchProjectParentModal projectIds ->
            object "batch-project-parent" [ ( "projectIds", Encode.list Encode.string projectIds ) ]

        ProjectDependenciesModal projectId ->
            object "project-dependencies" [ ( "projectId", Encode.string projectId ) ]

        SetActionStatus actionId status ->
            object "set-action-status"
                [ ( "actionId", Encode.string actionId ), ( "status", ActionStatus.encode status ) ]

        SetActionPriorities actionIds ->
            object "set-action-priorities"
                [ ( "actionIds", Encode.list Encode.string actionIds ) ]

        SetActionContext actionId context ->
            object "update-action"
                [ ( "actionId", Encode.string actionId ), ( "context", Encode.string context ) ]

        SetActionMode actionId mode ->
            object "update-action"
                [ ( "actionId", Encode.string actionId ), ( "mode", Encode.string mode ) ]

        SetActionFocus actionId focus ->
            object "update-action"
                [ ( "actionId", Encode.string actionId ), ( "focus", Encode.bool focus ) ]

        ClearFocus ->
            object "clear-focus" []

        LimitReadingList ->
            object "limit-reading-list" []

        SetFocusOnly on ->
            object "set-focus-only" [ ( "on", Encode.bool on ) ]

        SetQuickWins on ->
            object "set-quick-wins" [ ( "on", Encode.bool on ) ]

        FillInEnergy actionId energy ->
            object "fill-in-detail" [ ( "actionId", Encode.string actionId ), ( "energy", Encode.string (Energy.key energy) ) ]

        FillInMode actionId mode ->
            object "fill-in-detail" [ ( "actionId", Encode.string actionId ), ( "mode", Encode.string mode ) ]

        FillInEstimate actionId minutes ->
            object "fill-in-detail" [ ( "actionId", Encode.string actionId ), ( "estimate", Encode.int minutes ) ]

        TrashAction actionId ->
            object "trash-action" [ ( "actionId", Encode.string actionId ) ]

        DelegateActionByEmail actionId ->
            object "delegate-action" [ ( "actionId", Encode.string actionId ) ]

        MoveActionToInbox actionId ->
            object "move-action-to-inbox" [ ( "actionId", Encode.string actionId ) ]

        CreateAction input ->
            object "save-new-action"
                [ ( "input"
                  , Encode.object
                        ([ ( "title", Encode.string input.title )
                         , ( "status", ActionStatus.encode input.status )
                         , ( "context", Encode.string input.context )
                         , ( "mode", Encode.string input.mode )
                         , ( "focus", Encode.bool input.focus )
                         ]
                            ++ maybeIdField "projectId" input.projectId
                            ++ maybeStringField "energy" (Maybe.map Energy.key input.energy)
                            ++ presentString "due" input.due
                            ++ maybeStringField "waitingSince" input.waitingSince
                            ++ maybeStringField "followUp" input.followUp
                            ++ maybeIntField "estimate" input.estimate
                            ++ scheduleField input.schedule
                        )
                  )
                ]

        UpdateAction actionId changes ->
            object "save-action"
                [ ( "actionId", Encode.string actionId )
                , ( "changes"
                  , Encode.object
                        ([ ( "title", Encode.string changes.title )
                         , ( "status", ActionStatus.encode changes.status )
                         , ( "projectId", Encode.string (Maybe.withDefault "" changes.projectId) )
                         , ( "context", Encode.string changes.context )
                         , ( "mode", Encode.string changes.mode )
                         , ( "focus", Encode.bool changes.focus )
                         , ( "energy", Encode.string (Maybe.map Energy.key changes.energy |> Maybe.withDefault "") )
                         , ( "estimate", Encode.int (Maybe.withDefault 0 changes.estimate) )
                         , ( "due", Encode.string changes.due )
                         , ( "followUp", Encode.string changes.followUp )
                         ]
                            ++ maybeStringField "waitingSince" changes.waitingSince
                            ++ scheduleField changes.schedule
                        )
                  )
                ]

        ScheduleAction actionId schedule ->
            object "schedule-action"
                ([ ( "actionId", Encode.string actionId ) ] ++ scheduleField (Just schedule))

        ConvertActionToSubproject fields ->
            object "convert-action-to-subproject"
                [ ( "actionId", Encode.string fields.actionId )
                , ( "title", Encode.string fields.title )
                , ( "parentProjectId", Encode.string fields.parentProjectId )
                ]

        SetProjectStatus projectId status ->
            object "set-project-status"
                [ ( "projectId", Encode.string projectId ), ( "status", ProjectStatus.encode status ) ]

        SetProjectFocus projectId focus ->
            object "set-project-focus"
                [ ( "projectId", Encode.string projectId ), ( "focus", Encode.bool focus ) ]

        SetProjectArea projectId area ->
            object "set-project-area"
                [ ( "projectId", Encode.string projectId ), ( "area", Encode.string area ) ]

        MoveSubproject projectId status beforeId ->
            object "move-subproject"
                ([ ( "projectId", Encode.string projectId ), ( "status", ProjectStatus.encode status ) ]
                    ++ maybeIdField "beforeId" beforeId
                )

        TrashProject projectId ->
            object "trash-project" [ ( "projectId", Encode.string projectId ) ]

        TrashProjects projectIds ->
            object "trash-projects" [ ( "projectIds", Encode.list Encode.string projectIds ) ]

        CreateProject input ->
            object "save-new-project"
                [ ( "input"
                  , Encode.object
                        ([ ( "title", Encode.string input.title )
                         , ( "status", ProjectStatus.encode input.status )
                         , ( "area", Encode.string input.area )
                         , ( "image", Encode.string input.image )
                         , ( "tags", Encode.list Encode.string input.tags )
                         , ( "desiredOutcome", Encode.string input.desiredOutcome )
                         ]
                            ++ maybeIdField "parentProjectId" input.parentProjectId
                        )
                  )
                ]

        UpdateProject projectId changes ->
            object "save-project"
                [ ( "projectId", Encode.string projectId )
                , ( "changes"
                  , Encode.object
                        [ ( "title", Encode.string changes.title )
                        , ( "status", ProjectStatus.encode changes.status )
                        , ( "activateAt", Encode.string changes.activateAt )
                        , ( "area", Encode.string changes.area )
                        , ( "image", Encode.string changes.image )
                        , ( "tags", Encode.list Encode.string changes.tags )
                        , ( "reviewed", Encode.string changes.reviewed )
                        , ( "parentProjectId", Encode.string (Maybe.withDefault "" changes.parentProjectId) )
                        ]
                  )
                ]

        AddProjectTags projectIds tags ->
            object "add-project-tags"
                [ ( "projectIds", Encode.list Encode.string projectIds )
                , ( "tags", Encode.list Encode.string tags )
                ]

        SetProjectsParent projectIds maybeParent ->
            object "set-projects-parent"
                [ ( "projectIds", Encode.list Encode.string projectIds )
                , ( "parentProjectId", Encode.string (Maybe.withDefault "" maybeParent) )
                ]

        SetProjectBlockers projectId blockers ->
            object "set-project-blockers"
                [ ( "projectId", Encode.string projectId )
                , ( "blockedByProjectIds", Encode.list Encode.string blockers )
                ]

        LoadProjectDetail projectId ->
            object "load-project-detail" [ ( "projectId", Encode.string projectId ) ]

        SetDesiredOutcome projectId body ->
            object "set-desired-outcome"
                [ ( "projectId", Encode.string projectId ), ( "body", Encode.string body ) ]

        AddDiaryEntry projectId body ->
            object "add-diary-entry"
                [ ( "projectId", Encode.string projectId ), ( "body", Encode.string body ) ]

        CreateSupportNote projectId title ->
            object "create-support-note"
                [ ( "projectId", Encode.string projectId ), ( "title", Encode.string title ) ]

        CreateSupportGroup projectId ->
            object "create-support-group" [ ( "projectId", Encode.string projectId ) ]

        ShowSupportMenu projectId itemId x y ->
            object "show-support-menu"
                [ ( "projectId", Encode.string projectId ), ( "itemId", Encode.string itemId ), ( "x", Encode.float x ), ( "y", Encode.float y ) ]

        ShowSupportGroupMenu projectId group x y ->
            object "show-support-group-menu"
                [ ( "projectId", Encode.string projectId ), ( "group", Encode.string group ), ( "x", Encode.float x ), ( "y", Encode.float y ) ]

        MoveSupportItem projectId itemId group beforeId ->
            object "move-support-item"
                ([ ( "projectId", Encode.string projectId ), ( "itemId", Encode.string itemId ), ( "group", Encode.string group ) ]
                    ++ maybeIdField "beforeId" beforeId
                )

        MoveSupportGroup projectId group before ->
            object "move-support-group"
                ([ ( "projectId", Encode.string projectId ), ( "group", Encode.string group ) ]
                    ++ maybeIdField "before" before
                )

        SetSupportSort sort ->
            object "set-support-sort" [ ( "sort", Encode.string sort ) ]

        LinkProjectFile projectId ->
            object "link-project-file" [ ( "projectId", Encode.string projectId ) ]

        AddProjectLink projectId url title ->
            object "add-project-link"
                [ ( "projectId", Encode.string projectId ), ( "url", Encode.string url ), ( "title", Encode.string title ) ]

        ReadSupportNote projectId path ->
            object "read-support-note"
                [ ( "projectId", Encode.string projectId ), ( "path", Encode.string path ) ]

        UpdateSupportNote projectId path body ->
            object "update-support-note"
                [ ( "projectId", Encode.string projectId )
                , ( "path", Encode.string path )
                , ( "body", Encode.string body )
                ]

        SaveProjectPreferences preferences ->
            object "save-project-preferences"
                [ ( "columns", Encode.list ProjectStatus.encode preferences.columns )
                , ( "showImages", Encode.bool preferences.showImages )
                , ( "columnsBy", Encode.string (Settings.projectColumnsByKey preferences.columnsBy) )
                , ( "sections", Encode.string (Settings.projectSectionsKey preferences.sections) )
                ]

        ReviewSomedayProject projectId activateAt ->
            object "review-someday-project"
                [ ( "projectId", Encode.string projectId ), ( "activateAt", Encode.string activateAt ) ]

        OpenSomedayReview ->
            object "open-someday-review" []

        DelegateProject projectId ->
            object "delegate-project" [ ( "projectId", Encode.string projectId ) ]

        ExportProject projectId ->
            object "export-project" [ ( "projectId", Encode.string projectId ) ]

        AnswerAgentQuestion runId questionId answer ->
            object "answer-agent-question"
                [ ( "runId", Encode.string runId )
                , ( "questionId", Encode.string questionId )
                , ( "answer", Encode.string answer )
                ]

        StopAgentRun runId ->
            object "stop-agent-run" [ ( "runId", Encode.string runId ) ]

        RerunAgentRun runId ->
            object "rerun-agent-run" [ ( "runId", Encode.string runId ) ]

        UpdateCodeRun runId ->
            object "update-code-run" [ ( "runId", Encode.string runId ) ]

        PlanProject projectId ->
            object "plan-project" [ ( "projectId", Encode.string projectId ) ]

        ChatAboutProject projectId ->
            object "chat-about-project" [ ( "projectId", Encode.string projectId ) ]

        CreateProjectImage projectId ->
            object "create-project-image" [ ( "projectId", Encode.string projectId ) ]

        LinkLinearIssue projectId ->
            object "link-linear-issue" [ ( "projectId", Encode.string projectId ) ]

        UnlinkLinearIssue projectId ->
            object "unlink-linear-issue" [ ( "projectId", Encode.string projectId ) ]

        OrganiseIdea idea ->
            object "organise-idea"
                [ ( "projectId", Encode.string idea.projectId )
                , ( "path", Encode.string idea.path )
                , ( "text", Encode.string idea.text )
                , ( "as", Encode.string idea.as_ )
                ]

        DeleteAgentRun runId ->
            object "delete-agent-run" [ ( "runId", Encode.string runId ) ]

        OpenSitting projectId ->
            object "open-sitting" [ ( "projectId", Encode.string projectId ) ]

        StartSitting fields ->
            object "start-sitting"
                [ ( "projectId", Encode.string fields.projectId )
                , ( "intention", Encode.string fields.intention )
                , ( "focusActionIds", Encode.list Encode.string fields.focusActionIds )
                , ( "minutes", Encode.int fields.minutes )
                ]

        PauseSitting ->
            object "pause-sitting" []

        ResumeSitting ->
            object "resume-sitting" []

        FinishSitting outcome reflection ->
            object "finish-sitting"
                [ ( "outcome", Maybe.map SittingOutcome.encode outcome |> Maybe.withDefault Encode.null )
                , ( "reflection", Encode.string reflection )
                ]

        DiscardSitting ->
            object "discard-sitting" []

        SetSittingNotes notes ->
            object "set-sitting-notes" [ ( "notes", Encode.string notes ) ]

        LogSitting fields ->
            object "log-sitting"
                [ ( "projectId", Encode.string fields.projectId )
                , ( "start", Encode.string fields.start )
                , ( "minutes", Encode.int fields.minutes )
                , ( "intention", Encode.string fields.intention )
                , ( "outcome", Maybe.map SittingOutcome.encode fields.outcome |> Maybe.withDefault Encode.null )
                , ( "reflection", Encode.string fields.reflection )
                ]

        SetSittingSound sound ->
            object "set-sitting-sound" [ ( "sound", Encode.string sound ) ]

        RefreshWorkBalance ->
            object "refresh-work-balance" []

        CompleteSittingAction actionId ->
            object "complete-sitting-action" [ ( "actionId", Encode.string actionId ) ]

        StartChecklistSitting fields ->
            object "start-checklist-sitting"
                [ ( "path", Encode.string fields.path )
                , ( "intention", Encode.string fields.intention )
                , ( "minutes", Encode.int fields.minutes )
                ]

        StartFocusSitting fields ->
            object "start-focus-sitting"
                [ ( "intention", Encode.string fields.intention )
                , ( "focusActionIds", Encode.list Encode.string fields.focusActionIds )
                , ( "minutes", Encode.int fields.minutes )
                ]

        OpenChecklistSitting path ->
            object "open-checklist-sitting" [ ( "path", Encode.string path ) ]

        StartChecklistRun path ->
            object "start-checklist-run" [ ( "path", Encode.string path ) ]

        ShowChecklistRun maybeRunId ->
            object "show-checklist-run" [ ( "runId", Maybe.map Encode.string maybeRunId |> Maybe.withDefault Encode.null ) ]

        OpenChecklistRun runId ->
            object "open-checklist-run" [ ( "runId", Encode.string runId ) ]

        MarkChecklistItem fields ->
            object "mark-checklist-item"
                [ ( "runId", Encode.string fields.runId )
                , ( "key", Encode.string fields.key )
                , ( "state", Checklist.encodeMarkState fields.state )
                ]

        FinishChecklistRun runId ->
            object "finish-checklist-run" [ ( "runId", Encode.string runId ) ]

        DiscardChecklistRun runId ->
            object "discard-checklist-run" [ ( "runId", Encode.string runId ) ]

        CaptureFromChecklist fields ->
            object "capture-from-checklist" [ ( "path", Encode.string fields.path ), ( "text", Encode.string fields.text ) ]

        ChatSignIn ->
            object "chat-sign-in" []

        OpenChat path ->
            object "open-chat" [ ( "path", Encode.string path ) ]

        NewChat ->
            object "new-chat" []

        SendChat fields ->
            object "send-chat"
                [ ( "path", Encode.string fields.path )
                , ( "text", Encode.string fields.text )
                , ( "model", Encode.string fields.model )
                ]

        RetryChat fields ->
            object "retry-chat" [ ( "path", Encode.string fields.path ), ( "model", Encode.string fields.model ) ]

        StopChat ->
            object "stop-chat" []

        SetChatModel model ->
            object "set-chat-model" [ ( "model", Encode.string model ) ]

        SetChatEffort effort ->
            object "set-chat-effort" [ ( "effort", Encode.string effort ) ]

        AttachChatNote path ->
            object "attach-chat-note" [ ( "path", Encode.string path ) ]

        DetachChatNote fields ->
            object "detach-chat-note" [ ( "path", Encode.string fields.path ), ( "link", Encode.string fields.link ) ]

        MoveChatToProject path ->
            object "move-chat-to-project" [ ( "path", Encode.string path ) ]

        CheckIn answers ->
            object "check-in"
                [ ( "answers"
                  , Encode.object
                        [ ( "energy", Encode.int answers.energy )
                        , ( "tiredness", Encode.int answers.tiredness )
                        , ( "mood", Encode.int answers.mood )
                        , ( "stress", Encode.int answers.stress )
                        , ( "available", Encode.string answers.available )
                        , ( "hungry", Encode.bool answers.hungry )
                        , ( "thirsty", Encode.bool answers.thirsty )
                        , ( "restless", Encode.bool answers.restless )
                        , ( "mode", Encode.string answers.mode )
                        , ( "contexts", Encode.list Encode.string answers.contexts )
                        , ( "note", Encode.string answers.note )
                        , ( "away", Encode.list Encode.string answers.away )
                        ]
                  )
                ]

        QuickLook fields ->
            object "quick-look" [ ( "energy", Encode.string fields.energy ), ( "available", Encode.string fields.available ), ( "mode", Encode.string fields.mode ), ( "contexts", Encode.list Encode.string fields.contexts ) ]

        Calm on ->
            object "calm" [ ( "on", Encode.bool on ) ]

        TakeSuggestion fields ->
            object "take-suggestion" [ ( "checkInId", Encode.string fields.checkInId ), ( "id", Encode.string fields.id ) ]

        DismissSuggestion fields ->
            object "dismiss-suggestion" [ ( "checkInId", Encode.string fields.checkInId ), ( "id", Encode.string fields.id ) ]

        FinishSuggestion fields ->
            object "finish-suggestion" [ ( "checkInId", Encode.string fields.checkInId ), ( "id", Encode.string fields.id ) ]

        OpenSuggestion id ->
            object "open-suggestion" [ ( "id", Encode.string id ) ]

        RankAgain ->
            object "rank-again" []

        NewCheckIn ->
            object "new-check-in" []

        BackToSuggestions ->
            object "back-to-suggestions" []

        OpenFillIn ->
            object "open-fill-in" []

        DismissFillIn ->
            object "dismiss-fill-in" []

        Decide fields ->
            object "decide"
                [ ( "key", Encode.string fields.key )
                , ( "choice", Encode.string fields.choice )
                , ( "words", Encode.string fields.words )
                , ( "context", Encode.string fields.context )
                ]

        PutOffDecision key ->
            object "put-off-decision" [ ( "key", Encode.string key ) ]

        UndoDecision ->
            object "undo-decision" []

        AnswerPhysicalInbox fields ->
            object "answer-physical-inbox" [ ( "empty", Encode.bool fields.empty ), ( "words", Encode.string fields.words ) ]

        AddPhotos ->
            object "add-photos" []

        OpenView view ->
            object "open-view" [ ( "view", Encode.string view ) ]

        OpenTodaySuggestion id ->
            object "open-today-suggestion" [ ( "id", Encode.string id ) ]

        StartActionSitting fields ->
            object "start-action-sitting" [ ( "actionId", Encode.string fields.actionId ), ( "minutes", Encode.int fields.minutes ) ]

        FinishActionSitting done ->
            object "finish-action-sitting" [ ( "done", Encode.bool done ) ]

        OpenContext context ->
            object "open-context" [ ( "context", Encode.string context ) ]

        PutOffReview projectId ->
            object "put-off-review" [ ( "projectId", Encode.string projectId ) ]

        LeaveReview ->
            object "leave-review" []

        OpenOverview ->
            object "open-overview" []

        FinishOverview ->
            object "finish-overview" []

        ParkProject projectId ->
            object "park-project" [ ( "projectId", Encode.string projectId ) ]

        UnparkProject projectId ->
            object "unpark-project" [ ( "projectId", Encode.string projectId ) ]

        LoadReviewProject projectId ->
            object "load-review-project" [ ( "projectId", Encode.string projectId ) ]

        CreateReviewAction fields ->
            object "create-review-action"
                [ ( "title", Encode.string fields.title )
                , ( "projectId", Encode.string fields.projectId )
                , ( "context", Encode.string fields.context )
                , ( "mode", Encode.string fields.mode )
                ]

        CompleteProjectReview projectId maybeOutcome activeIds ->
            reviewCommand "complete-project-review" projectId maybeOutcome activeIds

        CompleteReviewProject projectId maybeOutcome ->
            object "complete-review-project"
                (( "projectId", Encode.string projectId ) :: maybeStringField "desiredOutcome" maybeOutcome)

        MoveReviewToSomeday projectId maybeOutcome activeIds ->
            reviewCommand "move-review-to-someday" projectId maybeOutcome activeIds

        SaveBrainstorm actionId ideas maybeOutcome maybePurpose ->
            object "save-brainstorm"
                ([ ( "actionId", Encode.string actionId ), ( "ideas", Encode.string ideas ) ]
                    ++ maybeStringField "desiredOutcome" maybeOutcome
                    ++ maybeStringField "purpose" maybePurpose
                )

        SaveProjectBrainstorm plan ->
            object "save-project-brainstorm"
                [ ( "projectId", Encode.string plan.projectId )
                , ( "purpose", Encode.string plan.purpose )
                , ( "desiredOutcome", Encode.string plan.desiredOutcome )
                , ( "ideas", Encode.string plan.ideas )
                ]

        SaveStandaloneBrainstorm topic ideas ->
            object "save-standalone-brainstorm"
                [ ( "topic", Encode.string topic ), ( "ideas", Encode.string ideas ) ]

        SavePlan plan ->
            object "save-plan" [ ( "plan", encodePlan plan ) ]

        ShuffleBrainstormWords ->
            object "shuffle-brainstorm-words" []

        BrainstormMaterial projectId ->
            object "brainstorm-material" [ ( "projectId", Encode.string projectId ) ]

        FocusBrainstormIdeas start end ->
            object "focus-brainstorm-ideas" [ ( "start", Encode.int start ), ( "end", Encode.int end ) ]

        SuggestBrainstormIdeas fields ->
            object "suggest-brainstorm-ideas"
                [ ( "topic", Encode.string fields.topic )
                , ( "desiredOutcome", Encode.string fields.desiredOutcome )
                , ( "ideas", Encode.string fields.ideas )
                , ( "offered", Encode.list Encode.string fields.offered )
                ]

        RefreshFeeds ->
            object "refresh-feeds" []

        AddFeed ->
            object "add-feed" []

        OpenSettings ->
            object "open-settings" []

        KeepFeedItems keys ->
            object "keep-feed-items" [ ( "keys", Encode.list Encode.string keys ) ]

        ReadFeedItem key comments ->
            object "read-feed-item" [ ( "key", Encode.string key ), ( "comments", Encode.bool comments ) ]

        DiscardFeedItems keys ->
            object "discard-feed-items" [ ( "keys", Encode.list Encode.string keys ) ]

        UndoFeedDiscard ->
            object "undo-feed-discard" []

        OpenLink url ->
            object "open-link" [ ( "url", Encode.string url ) ]

        OpenNoteLink link sourcePath ->
            object "open-note-link" [ ( "link", Encode.string link ), ( "sourcePath", Encode.string sourcePath ) ]

        ReadInboxBody itemId ->
            object "read-inbox-body" [ ( "itemId", Encode.string itemId ) ]

        ReadDesiredOutcome projectId ->
            object "read-desired-outcome" [ ( "projectId", Encode.string projectId ) ]

        ShowProjectIssues ->
            object "show-project-issues" []

        SuggestProcessing request ->
            object "suggest-processing" [ ( "request", request ) ]

        TranscribeInboxItem itemId ->
            object "transcribe-inbox-item" [ ( "itemId", Encode.string itemId ) ]

        ReadPhotoText itemId ->
            object "read-photo-text" [ ( "itemId", Encode.string itemId ) ]

        KeepPhotoText itemId words ->
            object "keep-photo-text" [ ( "itemId", Encode.string itemId ), ( "text", Encode.string words ) ]

        TrashInboxItem itemId ->
            object "trash-inbox-item" [ ( "itemId", Encode.string itemId ) ]

        TrashInboxItems itemIds ->
            object "trash-inbox-items" [ ( "itemIds", Encode.list Encode.string itemIds ) ]

        OpenMail itemId ->
            object "open-mail" [ ( "itemId", Encode.string itemId ) ]

        ReviewPullRequest itemId ->
            object "review-pull-request" [ ( "itemId", Encode.string itemId ) ]

        ReadNewsletter itemId ->
            object "read-newsletter" [ ( "itemId", Encode.string itemId ) ]

        CreateLinearProject itemId ->
            object "create-linear-project" [ ( "itemId", Encode.string itemId ) ]

        ProcessInbox itemId disposition input ->
            object "process-inbox"
                [ ( "itemId", Encode.string itemId )
                , ( "operation", Encode.string (dispositionKey disposition) )
                , ( "input", encodeInboxInput input )
                ]

        CombineInboxItems itemIds disposition input ->
            object "combine-inbox-items"
                [ ( "itemIds", Encode.list Encode.string itemIds )
                , ( "operation", Encode.string (dispositionKey disposition) )
                , ( "input", encodeInboxInput input )
                ]

        ProcessInboxItems project decisions ->
            object "process-inbox-items"
                [ ( "project", encodeInboxInput project )
                , ( "decisions", Encode.list encodeInboxDecision decisions )
                ]

        CaptureInboxItem title ->
            object "capture-inbox-item" [ ( "title", Encode.string title ) ]

        ParseImportList kind text ->
            object "parse-import-list"
                [ ( "kind", Encode.string (importKindKey kind) ), ( "text", Encode.string text ) ]

        ImportActionList maybeProjectId text ->
            object "import-action-list"
                ([ ( "text", Encode.string text ) ] ++ maybeIdField "projectId" maybeProjectId)

        ImportSubprojectList parentProjectId text ->
            object "import-subproject-list"
                [ ( "parentProjectId", Encode.string parentProjectId ), ( "text", Encode.string text ) ]

        SubmitPrompt value ->
            object "submit-prompt" [ ( "value", Encode.string value ) ]

        CloseModal ->
            object "close-modal" []

        SetActiveSavedView maybeId ->
            object "set-active-saved-view"
                [ ( "savedViewId", Maybe.map Encode.string maybeId |> Maybe.withDefault Encode.null ) ]

        UpsertSavedView saved activate ->
            object "upsert-saved-view"
                [ ( "view", Settings.encodeSavedView saved ), ( "activate", Encode.bool activate ) ]

        DeleteSavedView savedId ->
            object "delete-saved-view" [ ( "savedViewId", Encode.string savedId ) ]


encodeMenuEntry : MenuEntry -> Encode.Value
encodeMenuEntry entry =
    case entry of
        MenuSeparator ->
            Encode.object [ ( "separator", Encode.bool True ) ]

        MenuItem label command ->
            Encode.object [ ( "label", Encode.string label ), ( "command", encode command ) ]

        MenuSubmenu label entries ->
            Encode.object [ ( "label", Encode.string label ), ( "entries", Encode.list encodeMenuEntry entries ) ]


maybeIntField : String -> Maybe Int -> List ( String, Encode.Value )
maybeIntField name value =
    case value of
        Just number ->
            [ ( name, Encode.int number ) ]

        Nothing ->
            []


encodeInboxDecision : ( InboxItemId, InboxDecision ) -> Encode.Value
encodeInboxDecision ( itemId, decision ) =
    let
        role name fields =
            Encode.object (( "itemId", Encode.string itemId ) :: ( "role", Encode.string name ) :: fields)
    in
    case decision of
        InboxAction { action, context } ->
            role "action" [ ( "action", Encode.string action ), ( "context", Encode.string context ) ]

        InboxIdea ->
            role "idea" []

        InboxNote ->
            role "note" []

        InboxDelete ->
            role "delete" []


encodeInboxInput : InboxInput -> Encode.Value
encodeInboxInput input =
    Encode.object
        ([ ( "status", ActionStatus.encode input.status ), ( "fileOriginal", Encode.bool input.fileOriginal ) ]
            ++ maybeIdField "projectId" input.projectId
            ++ presentString "projectTitle" input.projectTitle
            ++ presentString "desiredOutcome" input.desiredOutcome
            ++ presentString "nextAction" input.nextAction
            ++ presentString "context" input.context
            ++ presentString "mode" input.mode
            ++ maybeStringField "energy" (Maybe.map Energy.key input.energy)
            ++ maybeIntField "estimate" input.estimate
            ++ (if input.status == ActionStatus.Waiting then
                    presentString "waitingSince" input.waitingSince ++ presentString "followUp" input.followUp

                else
                    []
               )
            ++ scheduleField input.schedule
        )


dispositionKey : Disposition -> String
dispositionKey disposition =
    case disposition of
        CreateNextAction ->
            "next-action"

        FileAsReference ->
            "file"

        ParkAsSomeday ->
            "someday"

        ParkAsBacklog ->
            "backlog"


importKindKey : ImportKind -> String
importKindKey kind =
    case kind of
        ImportActions ->
            "actions"

        ImportSubprojects ->
            "subprojects"


reviewCommand : String -> ProjectId -> Maybe String -> List ProjectId -> Encode.Value
reviewCommand kind projectId maybeOutcome activeIds =
    object kind
        ([ ( "projectId", Encode.string projectId )
         , ( "activeProjectIds", Encode.list Encode.string activeIds )
         ]
            ++ maybeStringField "desiredOutcome" maybeOutcome
        )


scheduleField : Maybe ScheduleInput -> List ( String, Encode.Value )
scheduleField maybeSchedule =
    case maybeSchedule of
        Nothing ->
            []

        Just (AllDayOn date) ->
            [ ( "schedule", Encode.object [ ( "kind", Encode.string "all-day" ), ( "date", Encode.string date ) ] ) ]

        Just (TimedAt localStart minutes) ->
            [ ( "schedule"
              , Encode.object
                    [ ( "kind", Encode.string "timed" )
                    , ( "localStart", Encode.string localStart )
                    , ( "durationMinutes", Encode.int minutes )
                    ]
              )
            ]


object : String -> List ( String, Encode.Value ) -> Encode.Value
object kind fields =
    Encode.object (( "type", Encode.string kind ) :: fields)


maybeIdField : String -> Maybe String -> List ( String, Encode.Value )
maybeIdField name maybeValue =
    case maybeValue of
        Just value ->
            [ ( name, Encode.string value ) ]

        Nothing ->
            []


maybeStringField : String -> Maybe String -> List ( String, Encode.Value )
maybeStringField =
    maybeIdField


presentString : String -> String -> List ( String, Encode.Value )
presentString name value =
    if String.isEmpty value then
        []

    else
        [ ( name, Encode.string value ) ]


encodePlan : ProjectPlan -> Encode.Value
encodePlan plan =
    let
        strings =
            Encode.list Encode.string

        step { text, context } =
            Encode.object [ ( "text", Encode.string text ), ( "context", Encode.string context ) ]

        part fields =
            Encode.object
                [ ( "key", Encode.string fields.key )
                , ( "projectId", Encode.string fields.projectId )
                , ( "title", Encode.string fields.title )
                , ( "after", Encode.string fields.after )
                , ( "next", Encode.list step fields.next )
                , ( "later", strings fields.later )
                ]

        idea { path, text } =
            Encode.object [ ( "path", Encode.string path ), ( "text", Encode.string text ) ]
    in
    Encode.object
        [ ( "projectId", Encode.string plan.projectId )
        , ( "title", Encode.string plan.title )
        , ( "purpose", Encode.string plan.purpose )
        , ( "desiredOutcome", Encode.string plan.desiredOutcome )
        , ( "actionId", Encode.string plan.actionId )
        , ( "ideas", Encode.string plan.ideas )
        , ( "next", Encode.list step plan.next )
        , ( "later", strings plan.later )
        , ( "parts", Encode.list part plan.parts )
        , ( "notes", strings plan.notes )
        , ( "someday", strings plan.someday )
        , ( "undecided", strings plan.undecided )
        , ( "taken", Encode.list idea plan.taken )
        ]
