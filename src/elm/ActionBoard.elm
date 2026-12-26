port module ActionBoard exposing (main)

import Browser
import Browser.Dom
import Dict exposing (Dict)
import Gtd.ActionStatus as ActionStatus exposing (ActionStatus)
import Gtd.Agenda as Agenda
import Gtd.Command.ActionBoard as Command exposing (Command, MenuEntry(..))
import Gtd.Data as Data exposing (Action, Project, Snapshot)
import Gtd.Days as Days exposing (DayProgress)
import Gtd.Detail as Detail exposing (Detail)
import Gtd.Energy as Energy exposing (Energy)
import Gtd.Estimate as Estimate
import Gtd.Hierarchy as Hierarchy
import Gtd.Id exposing (ActionId, ProjectId)
import Gtd.Keys as Keys
import Gtd.Mode as Mode
import Gtd.ProjectStatus as ProjectStatus exposing (ProjectStatus)
import Gtd.Settings as Settings
    exposing
        ( BoardConfiguration
        , DueRange(..)
        , Filter(..)
        , GroupBy(..)
        , MatchOperator(..)
        , SortDirection(..)
        , SortField(..)
        , VisibleColumns(..)
        )
import Gtd.Ui as Ui
import Html exposing (Html, article, button, div, h3, header, img, input, label, li, option, p, section, select, span, strong, text, ul)
import Html.Attributes exposing (alt, attribute, checked, class, classList, draggable, id, placeholder, selected, src, tabindex, title, type_, value)
import Html.Events exposing (custom, on, onCheck, onClick, onInput)
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Kit.Date as Date
import Kit.Host as Host exposing (Requests)
import Kit.Links as Links
import Kit.Ranking as Ranking
import Kit.Ui as Ui exposing (Key(..))
import Process
import Task
import Time


port toHost : Encode.Value -> Cmd msg


port fromHost : (Decode.Value -> msg) -> Sub msg


{-| Which bucket an Action falls into under the current grouping.
-}
type GroupKey
    = StatusGroup ActionStatus
    | ProjectGroup (Maybe ProjectId)
    | ContextGroup (Maybe String)
    | ModeGroup (Maybe String)
    | EnergyGroup (Maybe Energy)
    | EstimateGroup (Maybe Int)


type alias Group =
    { key : GroupKey, actions : List Action }


{-| The field a new filter asks about, as chosen in the builder.
-}
type FilterField
    = FieldStatus
    | FieldProject
    | FieldContext
    | FieldMode
    | FieldEnergy
    | FieldEstimate
    | FieldArea
    | FieldDue


{-| The comparison a due-date filter draft is set to, before it is given an operand.
-}
type DueOperator
    = OpBefore
    | OpOnOrBefore
    | OpAfter
    | OpOnOrAfter
    | OpWithinNextDays
    | OpIsEmpty
    | OpIsNotEmpty


type alias FilterDraft =
    { field : FilterField
    , operator : MatchOperator
    , value : String
    , dueOperator : DueOperator
    , dueValue : String
    }


{-| What a host reply should finish.
-}
type Pending
    = IgnoreReply
    | CreateSavedView
    | MoveAction ActionId ActionStatus
    | RankActions (List ActionId)


{-| A status already shown on the board while the host writes it. As with ranks,
`confirmed` means the host has answered, so the next snapshot is the truth either
way: a file that sync changed again must not keep showing this board's guess.
-}
type alias PendingMove =
    { status : ActionStatus, confirmed : Bool }


{-| A priority already shown on the board while the host writes it. `confirmed`
means the host has answered, so the next snapshot is authoritative either way.
-}
type alias PendingRank =
    { priority : Int, confirmed : Bool }


type alias Progress =
    { today : DayProgress
    , days : List DayProgress
    , streak : { days : Int, restDaysLeft : Int }

    -- Finished today, latest first: they leave the columns, so the board keeps them in sight below.
    , doneToday : List FinishedToday
    }


type alias FinishedToday =
    { id : ActionId, title : String, path : String, context : Maybe String }


type alias Celebration =
    { headline : String
    , big : Bool
    , note : Maybe String
    , memory : Maybe String
    , image : Maybe String
    }


{-| What narrows the board, set aside while it shows one context.
-}
type alias Shown =
    { configuration : BoardConfiguration
    , search : String
    , attentionOnly : Bool
    , focusOnly : Bool
    , quickWins : Bool
    }


type alias Model =
    { snapshot : Snapshot
    , activeViewId : Maybe String
    , configuration : BoardConfiguration
    , search : String
    , allProjects : Bool
    , filterOpen : Bool

    -- On a phone, whether everything beyond Quick Capture, the saved view and the
    -- Actions shows; elsewhere it always does.
    , controlsOpen : Bool

    -- Shows only the Actions that need attention, whatever the view filters or hides.
    , attentionOnly : Bool

    -- Shows only the Actions in focus, among those the view shows; kept per device by the host.
    , focusOnly : Bool

    -- Shows the quick wins instead of the columns, narrowed to one context or not; the
    -- switch is kept per device by the host.
    , quickWins : Bool
    , quickContext : Maybe (Maybe String)

    -- The Action taken in "What to do next?", shown above the columns whatever the view leaves out.
    , pinned : Maybe ActionId

    -- Lists the Next Actions lacking this detail instead of the board. The view, its filters and
    -- the switches above are left as they are, so closing the list is all it takes to go back.
    , missing : Maybe Detail

    -- Shows only one context's Actions, opened from Today, with what the board showed before.
    , here : Maybe { context : String, before : Shown }

    -- What got done day by day, from the host; the grid is open, and a day picked in it.
    , progress : Maybe Progress
    , progressOpen : Bool

    -- The picture of each Project that has one, from the host.
    , images : Dict ProjectId String
    , pickedDay : Maybe String

    -- The grid shows the whole year rather than the last weeks.
    , progressYear : Bool

    -- The foot's "Done today" lists its titles.
    , doneTodayOpen : Bool

    -- Beside the wide Next list, the Done column is one line until opened.
    , doneOpen : Bool

    -- For the keyboard: the card each column was left on, by the column's key, and a card to focus
    -- again once a snapshot has put it in its new place.
    , places : Dict String ActionId
    , refocus : Maybe ActionId

    -- The moment after an Action is ticked off, until it times out or is dismissed. The
    -- number tells a timer for an earlier one from the timer for this one.
    , celebration : Maybe Celebration
    , celebrationCount : Int

    -- The local day and minute, for today's Calendar Actions; `Nothing` until first read.
    , zone : Time.Zone
    , now : Maybe Time.Posix
    , draft : FilterDraft
    , dragged : Maybe ActionId
    , priorityDropTarget : Maybe ActionId
    , optimistic : Dict ActionId PendingMove

    -- Cards marked Done that settle away for a moment before they move (`finishDelay`).
    , finishing : List ActionId
    , optimisticRanks : Dict ActionId PendingRank
    , savedViewSeed : Int
    , requests : Requests Pending
    , fatalError : Maybe String

    -- The tab was closed: timers off (see `Host.isClosing`).
    , closed : Bool
    }


type Msg
    = GotHost Decode.Value
    | SearchChanged String
    | ToggleAllProjects Bool
    | ToggleFilters
    | ToggleControls
    | ToggleAttentionOnly
    | ToggleFocusOnly
    | ToggleQuickWins
    | PickQuickContext (Maybe (Maybe String))
    | Unpin
    | ShowMissing (Maybe Detail)
    | LeaveContext
    | ToggleProgress
    | ToggleDoneToday
    | ToggleDoneColumn
    | CardFocused String ActionId
    | SearchKey
    | ShowProgressYear Bool
    | PickDay String
    | DismissCelebration
    | CelebrationOver Int
    | GotZone Time.Zone
    | Tick Time.Posix
    | SelectSavedView String
    | SetGroupBy GroupBy
    | SetSections (Maybe GroupBy)
    | SetSortField SortField
    | ReverseSort
    | SaveView
    | SaveViewAs
    | DeleteView
    | SetFilterField FilterField
    | SetFilterOperator MatchOperator
    | SetFilterValue String
    | SetDueOperator DueOperator
    | SetDueValue String
    | AddFilter
    | RemoveFilter Int
    | ToggleColumn GroupKey
    | DragStarted ActionId
    | DragOver
    | DragOverCard ActionId
    | DragEnded
    | DropOn ActionStatus
    | DropBefore ActionId
    | CardKey ActionId Keys.Key
    | CancelCard ActionId
    | ToggleDone ActionId Bool
    | FinishCard ActionId
    | Focused (Result Browser.Dom.Error ())
    | Send Pending Command
    | NoOp


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , subscriptions =
            \model ->
                if model.closed then
                    Sub.none

                else
                    -- Twice a minute is enough for "In 25 min" and for noticing a new day.
                    Sub.batch [ fromHost GotHost, Time.every 30000 Tick ]
        , view = view
        }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    case Decode.decodeValue Data.snapshotDecoder flags of
        Ok snapshot ->
            let
                active =
                    snapshot.settings.activeSavedViewId

                configuration =
                    active
                        |> Maybe.andThen (Settings.findSavedView snapshot.settings.savedViews)
                        |> Maybe.map .configuration
                        |> Maybe.withDefault (Settings.defaultConfiguration snapshot.settings)
            in
            let
                model =
                    initialModel snapshot active configuration
            in
            ( { model
                | focusOnly = Decode.decodeValue (Decode.field "focusOnly" Decode.bool) flags |> Result.withDefault False
                , quickWins = Decode.decodeValue (Decode.field "quickWins" Decode.bool) flags |> Result.withDefault False
                , pinned = Decode.decodeValue (Decode.field "pinnedActionId" Decode.string) flags |> Result.toMaybe
                , progress = Decode.decodeValue (Decode.field "progress" progressDecoder) flags |> Result.toMaybe
                , images = Decode.decodeValue imagesDecoder flags |> Result.withDefault Dict.empty
              }
            , Task.perform GotZone Time.here
            )

        Err error ->
            let
                fallback =
                    initialModel Data.empty Nothing (Settings.defaultConfiguration Settings.empty)
            in
            ( { fallback | fatalError = Just (Decode.errorToString error) }, Cmd.none )


initialModel : Snapshot -> Maybe String -> BoardConfiguration -> Model
initialModel snapshot active configuration =
    { snapshot = snapshot
    , activeViewId = active
    , configuration = configuration
    , search = ""
    , allProjects = False
    , filterOpen = False
    , controlsOpen = False
    , attentionOnly = False
    , focusOnly = False
    , quickWins = False
    , quickContext = Nothing
    , pinned = Nothing
    , missing = Nothing
    , here = Nothing
    , progress = Nothing
    , progressOpen = False
    , images = Dict.empty
    , doneTodayOpen = False
    , doneOpen = False
    , places = Dict.empty
    , refocus = Nothing
    , progressYear = False
    , pickedDay = Nothing
    , celebration = Nothing
    , celebrationCount = 0
    , zone = Time.utc
    , now = Nothing
    , draft = initialDraft snapshot.today
    , dragged = Nothing
    , priorityDropTarget = Nothing
    , optimistic = Dict.empty
    , finishing = []
    , optimisticRanks = Dict.empty
    , savedViewSeed = 1
    , requests = Host.noRequests
    , fatalError = Nothing
    , closed = False
    }


initialDraft : String -> FilterDraft
initialDraft today =
    { field = FieldStatus
    , operator = Is
    , value = ActionStatus.key ActionStatus.Next
    , dueOperator = OpOnOrBefore
    , dueValue = today
    }


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            if Host.isClosing value then
                ( { model | closed = True }, Cmd.none )

            else
                receiveHost value model

        SearchChanged query ->
            ( { model | search = query }, Cmd.none )

        ToggleAllProjects shown ->
            ( { model | allProjects = shown }, Cmd.none )

        ToggleFilters ->
            ( { model | filterOpen = not model.filterOpen }, Cmd.none )

        ToggleControls ->
            ( { model | controlsOpen = not model.controlsOpen, progressOpen = False }, Cmd.none )

        ToggleAttentionOnly ->
            ( { model | attentionOnly = not model.attentionOnly }, Cmd.none )

        ToggleFocusOnly ->
            send IgnoreReply (Command.SetFocusOnly (not model.focusOnly)) { model | focusOnly = not model.focusOnly }

        ToggleQuickWins ->
            send IgnoreReply (Command.SetQuickWins (not model.quickWins)) { model | quickWins = not model.quickWins }

        PickQuickContext context ->
            ( { model | quickContext = context }, Cmd.none )

        Unpin ->
            ( { model | pinned = Nothing }, Cmd.none )

        ShowMissing detail ->
            ( { model | missing = detail }, Cmd.none )

        LeaveContext ->
            ( leaveContext model, Cmd.none )

        ToggleDoneToday ->
            ( { model | doneTodayOpen = not model.doneTodayOpen }, Cmd.none )

        ToggleDoneColumn ->
            ( { model | doneOpen = not model.doneOpen }, Cmd.none )

        CardFocused column actionId ->
            ( { model | places = Dict.insert column actionId model.places }, Cmd.none )

        SearchKey ->
            ( model, focusList model )

        ToggleProgress ->
            ( { model | progressOpen = not model.progressOpen, pickedDay = Nothing }, Cmd.none )

        ShowProgressYear year ->
            ( { model | progressYear = year, pickedDay = Nothing }, Cmd.none )

        PickDay day ->
            ( { model
                | pickedDay =
                    if model.pickedDay == Just day then
                        Nothing

                    else
                        Just day
              }
            , Cmd.none
            )

        DismissCelebration ->
            ( { model | celebration = Nothing }, Cmd.none )

        CelebrationOver count ->
            if count == model.celebrationCount then
                ( { model | celebration = Nothing }, Cmd.none )

            else
                ( model, Cmd.none )

        GotZone zone ->
            ( { model | zone = zone }, Task.perform Tick Time.now )

        Tick now ->
            let
                snapshot =
                    model.snapshot

                -- The host dates each snapshot, but none may come overnight: a board left
                -- open would go on judging overdue and follow-ups by yesterday.
                day =
                    Agenda.clock model.zone now |> .day
            in
            ( { model | now = Just now, snapshot = { snapshot | today = day } }, Cmd.none )

        SelectSavedView savedId ->
            let
                selectedView =
                    Settings.findSavedView model.snapshot.settings.savedViews savedId

                nextId =
                    Maybe.map .id selectedView

                configuration =
                    Maybe.map .configuration selectedView
                        |> Maybe.withDefault (Settings.defaultConfiguration model.snapshot.settings)

                settings =
                    model.snapshot.settings
            in
            send IgnoreReply
                (Command.SetActiveSavedView nextId)
                { model | activeViewId = nextId, configuration = configuration, attentionOnly = False, here = Nothing }

        SetGroupBy groupBy ->
            ( { model
                | configuration =
                    withConfiguration model
                        (\config ->
                            { config
                                | groupBy = groupBy
                                , visibleColumns = AllColumns

                                -- A column is never split by the field it already is.
                                , sections =
                                    if config.sections == Just groupBy then
                                        Nothing

                                    else
                                        config.sections
                            }
                        )
              }
            , Cmd.none
            )

        SetSections sections ->
            ( { model | configuration = withConfiguration model (\config -> { config | sections = sections }) }, Cmd.none )

        SetSortField field ->
            ( { model
                | configuration =
                    withConfiguration model (\config -> { config | sort = { field = field, direction = config.sort.direction } })
              }
            , Cmd.none
            )

        ReverseSort ->
            ( { model
                | configuration =
                    withConfiguration model
                        (\config -> { config | sort = { field = config.sort.field, direction = Settings.reverse config.sort.direction } })
              }
            , Cmd.none
            )

        SaveView ->
            case model.activeViewId of
                Just _ ->
                    saveCurrentView model

                Nothing ->
                    promptForView False model

        SaveViewAs ->
            promptForView True model

        DeleteView ->
            deleteCurrentView model

        SetFilterField field ->
            let
                draft =
                    model.draft

                switched =
                    { model | draft = { draft | field = field } }
            in
            -- Start from the option the value select shows first, so adding the
            -- filter untouched filters on what is on screen.
            ( { switched
                | draft =
                    { draft
                        | field = field
                        , value = filterValues switched |> List.head |> Maybe.map Tuple.first |> Maybe.withDefault ""
                    }
              }
            , Cmd.none
            )

        SetFilterOperator operator ->
            ( { model | draft = withDraft model (\draft -> { draft | operator = operator }) }, Cmd.none )

        SetFilterValue next ->
            ( { model | draft = withDraft model (\draft -> { draft | value = next }) }, Cmd.none )

        SetDueOperator operator ->
            ( { model
                | draft =
                    withDraft model
                        (\draft ->
                            { draft
                                | dueOperator = operator
                                , dueValue =
                                    if operator == OpWithinNextDays then
                                        "7"

                                    else
                                        model.snapshot.today
                            }
                        )
              }
            , Cmd.none
            )

        SetDueValue next ->
            ( { model | draft = withDraft model (\draft -> { draft | dueValue = next }) }, Cmd.none )

        AddFilter ->
            case draftFilter model of
                Just filter ->
                    ( { model | configuration = withConfiguration model (\config -> { config | filters = addFilter filter config.filters }) }, Cmd.none )

                Nothing ->
                    ( model, Cmd.none )

        RemoveFilter index ->
            ( { model | configuration = withConfiguration model (\config -> { config | filters = removeAt index config.filters }) }, Cmd.none )

        ToggleColumn key ->
            let
                shown =
                    columnCandidates model |> List.map groupKeyString

                visible =
                    case model.configuration.visibleColumns of
                        AllColumns ->
                            shown

                        OnlyColumns columns ->
                            columns

                wanted =
                    groupKeyString key

                next =
                    if List.member wanted visible then
                        List.filter ((/=) wanted) visible

                    else
                        List.filter (\candidate -> candidate == wanted || List.member candidate visible) shown
            in
            ( { model | configuration = withConfiguration model (\config -> { config | visibleColumns = OnlyColumns next }) }, Cmd.none )

        DragStarted actionId ->
            ( { model | dragged = Just actionId, priorityDropTarget = Nothing }, Cmd.none )

        DragOver ->
            ( { model | priorityDropTarget = Nothing }, Cmd.none )

        DragOverCard actionId ->
            ( { model | priorityDropTarget = Just actionId }, Cmd.none )

        DragEnded ->
            ( { model | dragged = Nothing, priorityDropTarget = Nothing }, Cmd.none )

        DropOn status ->
            case model.dragged of
                Just actionId ->
                    moveAction actionId status { model | dragged = Nothing, priorityDropTarget = Nothing }

                Nothing ->
                    ( model, Cmd.none )

        DropBefore targetId ->
            case model.dragged of
                Just actionId ->
                    if actionId == targetId then
                        ( { model | dragged = Nothing, priorityDropTarget = Nothing }, Cmd.none )

                    else
                        let
                            order =
                                priorityOrder model actionId targetId

                            -- The same ranks the host will write, shown straight away.
                            ranks =
                                order
                                    |> List.filterMap (\id -> Data.findAction id model.snapshot.actions)
                                    |> List.map (\action -> ( action.id, (effectiveAction model action).priority ))
                                    |> Ranking.ranksForOrder
                                    |> Dict.map (\_ priority -> { priority = priority, confirmed = False })

                            -- Reordering by hand is the Manual sort. The ranking starts from the
                            -- order on screen, so switching to it moves only the dropped card.
                            ( ranked, rankCmd ) =
                                send (RankActions (Dict.keys ranks))
                                    (Command.SetActionPriorities order)
                                    { model
                                        | dragged = Nothing
                                        , priorityDropTarget = Nothing
                                        , optimisticRanks = Dict.union ranks model.optimisticRanks
                                        , configuration =
                                            withConfiguration model
                                                (\config -> { config | sort = { field = SortByManual, direction = Ascending } })
                                    }
                        in
                        -- A card dropped onto a card in another status column joins that status too.
                        case crossColumnStatus model actionId targetId of
                            Just status ->
                                let
                                    ( moved, moveCmd ) =
                                        moveAction actionId status ranked
                                in
                                ( moved, Cmd.batch [ rankCmd, moveCmd ] )

                            Nothing ->
                                ( ranked, rankCmd )

                Nothing ->
                    ( model, Cmd.none )

        -- Ticked, the card is done; unticked again, it reopens as a Next Action.
        ToggleDone actionId done ->
            if done then
                startFinishing actionId model

            else
                moveAction actionId ActionStatus.Next model

        FinishCard actionId ->
            if List.member actionId model.finishing then
                moveOn actionId ActionStatus.Done { model | finishing = List.filter ((/=) actionId) model.finishing }

            else
                ( model, Cmd.none )

        CardKey actionId key ->
            case key of
                Keys.Plain (Character "d") ->
                    startFinishing actionId model

                Keys.Plain (Character "n") ->
                    moveOn actionId ActionStatus.Next model

                Keys.Plain (Character "w") ->
                    moveOn actionId ActionStatus.Waiting model

                Keys.Plain (Character "c") ->
                    moveOn actionId ActionStatus.Scheduled model

                Keys.Plain (Character "x") ->
                    moveOn actionId ActionStatus.Cancelled model

                Keys.Plain (Character "e") ->
                    send IgnoreReply (Command.EditActionModal actionId) model

                Keys.Plain Enter ->
                    send IgnoreReply (Command.EditActionModal actionId) model

                Keys.Plain (Character "f") ->
                    case Data.findAction actionId model.snapshot.actions of
                        Just action ->
                            -- Those in focus come first: the keyboard follows the card there.
                            send IgnoreReply (Command.SetActionFocus actionId (not action.focus)) { model | refocus = Just actionId }

                        Nothing ->
                            ( model, Cmd.none )

                Keys.Plain (Character "p") ->
                    case Data.findAction actionId model.snapshot.actions |> Maybe.andThen .projectId of
                        Just projectId ->
                            send IgnoreReply (Command.ShowProject projectId) model

                        Nothing ->
                            ( model, Cmd.none )

                Keys.Plain (Character "/") ->
                    ( model, Browser.Dom.focus searchId |> Task.attempt Focused )

                Keys.Plain ArrowDown ->
                    ( model, focusAdjacent 1 actionId model )

                Keys.Plain ArrowUp ->
                    ( model, focusAdjacent -1 actionId model )

                Keys.Plain _ ->
                    ( model, Cmd.none )

                Keys.ArrowLeft ->
                    ( model, focusBeside -1 actionId model )

                Keys.ArrowRight ->
                    ( model, focusBeside 1 actionId model )

        -- "Skip" on a reading card.
        CancelCard actionId ->
            moveAction actionId ActionStatus.Cancelled model

        Focused _ ->
            ( model, Cmd.none )

        Send pending command ->
            send pending command model

        NoOp ->
            ( model, Cmd.none )


withConfiguration : Model -> (BoardConfiguration -> BoardConfiguration) -> BoardConfiguration
withConfiguration model change =
    change model.configuration


withDraft : Model -> (FilterDraft -> FilterDraft) -> FilterDraft
withDraft model change =
    change model.draft


send : Pending -> Command -> Model -> ( Model, Cmd Msg )
send pending command model =
    let
        ( requestId, requests ) =
            Host.issue pending model.requests

        optimistic =
            case pending of
                MoveAction actionId status ->
                    Dict.insert actionId { status = status, confirmed = False } model.optimistic

                _ ->
                    model.optimistic
    in
    ( { model | requests = requests, optimistic = optimistic }
    , toHost (Host.envelope requestId (Command.encode command))
    )


{-| Marking a card Done lets it settle away first (a short check-and-fade, `is-finishing` in the
styles, switched off for reduced motion), then moves it as any other status change. A second
press while it settles changes nothing.
-}
startFinishing : ActionId -> Model -> ( Model, Cmd Msg )
startFinishing actionId model =
    case Data.findAction actionId model.snapshot.actions of
        Just action ->
            if action.status == ActionStatus.Done || List.member actionId model.finishing then
                ( model, Cmd.none )

            else
                ( { model | finishing = actionId :: model.finishing }
                , Process.sleep finishDelay |> Task.perform (\_ -> FinishCard actionId)
                )

        Nothing ->
            ( model, Cmd.none )


{-| How long a Done card settles before it moves; the animation in `styles.css` is as long.
-}
finishDelay : Float
finishDelay =
    280


{-| Moves a card straight away and lets the host correct it if the write fails.
A move that still needs something opens an editor instead, so no card is shown in
a column its file has not reached: the Action editor for a status that needs a
context the card lacks (a Waiting Action has none), the scheduler for a Calendar
Action without a time.
-}
moveAction : ActionId -> ActionStatus -> Model -> ( Model, Cmd Msg )
moveAction actionId status model =
    case Data.findAction actionId model.snapshot.actions of
        Nothing ->
            ( model, Cmd.none )

        Just action ->
            if action.status == status then
                ( model, Cmd.none )

            else
                send
                    (if ActionStatus.requiresContext status && String.isEmpty (String.trim (Maybe.withDefault "" action.context)) then
                        IgnoreReply

                     else if status == ActionStatus.Scheduled && Data.schedule action == Nothing then
                        IgnoreReply

                     else
                        MoveAction actionId status
                    )
                    (Command.SetActionStatus actionId status)
                    model


{-| The status of the column a card was dropped into, when the board is grouped by
status and that column is not the card's own.
-}
crossColumnStatus : Model -> ActionId -> ActionId -> Maybe ActionStatus
crossColumnStatus model actionId targetId =
    let
        statusOf id =
            Data.findAction id model.snapshot.actions
                |> Maybe.map (\action -> Dict.get action.id model.optimistic |> Maybe.map .status |> Maybe.withDefault action.status)
    in
    case ( model.configuration.groupBy, statusOf actionId, statusOf targetId ) of
        ( GroupByStatus, Just own, Just target ) ->
            if own /= target && target /= ActionStatus.Cancelled then
                Just target

            else
                Nothing

        _ ->
            Nothing


{-| A move made with a key. The card leaves its column, so the keyboard goes on to the next card
there (the previous one at the end) and a list can be gone through. A move that opens an editor
first leaves the card, and the keyboard, where they are.
-}
moveOn : ActionId -> ActionStatus -> Model -> ( Model, Cmd Msg )
moveOn actionId status model =
    let
        ( moved, command ) =
            moveAction actionId status model

        columnIn board =
            cardColumns False board |> List.filter (.ids >> List.member actionId) |> List.head

        left =
            columnIn model |> Maybe.map .ids |> Maybe.withDefault []

        ( after, before ) =
            ( left |> Keys.dropUntil actionId, left |> List.reverse |> Keys.dropUntil actionId )
    in
    if Maybe.map .key (columnIn moved) == Maybe.map .key (columnIn model) then
        ( moved, command )

    else
        -- The card now focused may be the same element drawn for another Action, which says nothing of a new focus.
        ( { moved
            | places =
                Maybe.map2 (\column next -> Dict.insert column.key next moved.places) (columnIn model) (List.head (after ++ before))
                    |> Maybe.withDefault moved.places
          }
        , Cmd.batch [ command, focusFirst (after ++ before) ]
        )


{-| The cards by column, in the order the keyboard walks them. `wide` is whether the Next list
has Calendar and the rest beside it, which only the page knows (`onWide`).
-}
cardColumns : Bool -> Model -> List { key : String, ids : List ActionId }
cardColumns wide model =
    let
        pinned =
            pinnedAction model

        groups =
            buildGroups model

        column group =
            { key = groupKeyString group.key
            , ids = todayInside groups model group ++ group.actions |> List.filter (not << isPinned pinned) |> List.map .id
            }
    in
    (case pinned of
        Just action ->
            [ { key = "pinned", ids = [ action.id ] } ]

        Nothing ->
            []
    )
        ++ List.map column
            (if wide then
                List.sortBy asideRank groups

             else
                groups
            )


{-| Beside the Next list, Calendar comes first: a time is a promise.
-}
asideRank : Group -> Int
asideRank group =
    case group.key of
        StatusGroup ActionStatus.Next ->
            0

        StatusGroup ActionStatus.Scheduled ->
            1

        StatusGroup ActionStatus.Waiting ->
            2

        StatusGroup ActionStatus.Done ->
            3

        _ ->
            4


{-| Runs a move with whether the wide layout is on: only there is the side a box of its own.
-}
onWide : (Bool -> List ActionId) -> Cmd Msg
onWide targets =
    Browser.Dom.getElement asideId
        |> Task.map (\side -> side.element.width > 0)
        |> Task.onError (\_ -> Task.succeed False)
        |> Task.andThen (targets >> List.map cardDomId >> Keys.focusShown)
        |> Task.attempt Focused


focusFirst : List ActionId -> Cmd Msg
focusFirst ids =
    ids |> List.map cardDomId |> Keys.focusShown |> Task.attempt Focused


{-| The first card of the board, or the one picked in "What to do next?".
-}
focusList : Model -> Cmd Msg
focusList model =
    onWide (\wide -> cardColumns wide model |> List.concatMap .ids)


{-| Up and down go through a column and on into the next one.
-}
focusAdjacent : Int -> ActionId -> Model -> Cmd Msg
focusAdjacent offset actionId model =
    onWide
        (\wide ->
            cardColumns wide model
                |> List.concatMap .ids
                |> (if offset > 0 then
                        identity

                    else
                        List.reverse
                   )
                |> Keys.dropUntil actionId
        )


{-| Left and right go to the nearest column with cards, to the card it was left on. Everything
beside the Next list is one step to its right.
-}
focusBeside : Int -> ActionId -> Model -> Cmd Msg
focusBeside offset actionId model =
    let
        place column =
            case Dict.get column.key model.places of
                Just actionLeft ->
                    if List.member actionLeft column.ids then
                        actionLeft :: column.ids

                    else
                        column.ids

                Nothing ->
                    column.ids

        next =
            ActionStatus.key ActionStatus.Next

        beside wide =
            let
                all =
                    cardColumns wide model |> List.filter (.key >> (/=) "pinned")

                ordered =
                    if offset > 0 then
                        all

                    else
                        List.reverse all

                own =
                    ordered |> List.filter (.ids >> List.member actionId) |> List.head |> Maybe.map .key

                further =
                    ordered |> List.map .key |> List.indexedMap Tuple.pair |> List.filter (\( _, key ) -> Just key == own) |> List.head

                reachable =
                    case further of
                        Just ( index, _ ) ->
                            List.drop (index + 1) ordered

                        Nothing ->
                            all
            in
            if wide && isWorkFirst (buildGroups model) then
                if offset < 0 then
                    List.filter (.key >> (==) next) reachable

                else if own == Just next || own == Nothing then
                    reachable

                else
                    []

            else
                reachable
    in
    onWide (beside >> List.concatMap place)


saveCurrentView : Model -> ( Model, Cmd Msg )
saveCurrentView model =
    case model.activeViewId of
        Nothing ->
            promptForView False model

        Just activeId ->
            let
                settings =
                    model.snapshot.settings

                views =
                    List.map
                        (\saved ->
                            if saved.id == activeId then
                                { saved | configuration = model.configuration }

                            else
                                saved
                        )
                        settings.savedViews
            in
            case List.filter (\saved -> saved.id == activeId) views |> List.head of
                Just saved ->
                    send IgnoreReply (Command.UpsertSavedView saved False) model

                Nothing ->
                    ( model, Cmd.none )


promptForView : Bool -> Model -> ( Model, Cmd Msg )
promptForView saveAs model =
    let
        activeName =
            model.activeViewId
                |> Maybe.andThen (Settings.findSavedView model.snapshot.settings.savedViews)
                |> Maybe.map .name
    in
    send CreateSavedView
        (Command.Prompt
            { title =
                if saveAs then
                    "Save board view as"

                else
                    "Save board view"
            , placeholder =
                if saveAs then
                    Maybe.map (\name -> name ++ " copy") activeName |> Maybe.withDefault "View name"

                else
                    "View name"
            }
        )
        model


createSavedView : String -> Model -> ( Model, Cmd Msg )
createSavedView name model =
    let
        -- The seed only ever grows, so two views saved before a snapshot lands still differ.
        viewId =
            "view-" ++ String.fromInt model.snapshot.revision ++ "-" ++ String.fromInt model.savedViewSeed

        saved =
            { id = viewId, name = name, configuration = model.configuration }
    in
    send IgnoreReply
        (Command.UpsertSavedView saved True)
        { model | activeViewId = Just viewId, savedViewSeed = model.savedViewSeed + 1 }


deleteCurrentView : Model -> ( Model, Cmd Msg )
deleteCurrentView model =
    case model.activeViewId of
        Nothing ->
            ( model, Cmd.none )

        Just activeId ->
            let
                settings =
                    model.snapshot.settings
            in
            send IgnoreReply
                (Command.DeleteSavedView activeId)
                { model | activeViewId = Nothing, configuration = Settings.defaultConfiguration settings }



-- HOST EVENTS


type HostEvent
    = SnapshotEvent Snapshot
    | ProgressEvent Progress
    | ImagesEvent (Dict ProjectId String)
    | CelebrateEvent Celebration
    | PinActionEvent ActionId
    | FocusListEvent
    | ShowMissingEvent Detail
    | ShowContextEvent String
    | Replied Host.Outcome


{-| Only this context's Actions, by status: nothing the view filters or hides may keep one away.
-}
showContext : String -> Model -> Model
showContext context model =
    let
        board =
            leaveContext model

        plain =
            Settings.defaultConfiguration board.snapshot.settings

        same name =
            String.toLower (String.trim name) == String.toLower context

        -- However it is capitalised: Today counts the spellings as one context.
        spellings =
            board.snapshot.actions |> List.filterMap .context |> List.filter same |> Ui.uniqueSorted
    in
    { board
        | here =
            Just
                { context = context
                , before =
                    { configuration = board.configuration
                    , search = board.search
                    , attentionOnly = board.attentionOnly
                    , focusOnly = board.focusOnly
                    , quickWins = board.quickWins
                    }
                }
        , configuration = { plain | filters = [ Settings.ByContext Settings.Is spellings ] }
        , search = ""
        , attentionOnly = False
        , focusOnly = False
        , quickWins = False
        , missing = Nothing
    }


leaveContext : Model -> Model
leaveContext model =
    case model.here of
        Just { before } ->
            { model
                | here = Nothing
                , configuration = before.configuration
                , search = before.search
                , attentionOnly = before.attentionOnly
                , focusOnly = before.focusOnly
                , quickWins = before.quickWins
            }

        Nothing ->
            model


receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    case Decode.decodeValue hostEventDecoder value of
        Ok (SnapshotEvent snapshot) ->
            ( { model
                | snapshot = snapshot
                , optimistic = Dict.filter (\actionId move -> not move.confirmed && not (converged actionId move.status snapshot)) model.optimistic
                , optimisticRanks =
                    Dict.filter (\actionId rank -> not rank.confirmed && not (rankLanded actionId rank snapshot)) model.optimisticRanks
                , fatalError = Nothing
                , refocus = Nothing
              }
            , case model.refocus of
                Just actionId ->
                    focusFirst [ actionId ]

                Nothing ->
                    Cmd.none
            )

        Ok FocusListEvent ->
            ( model, focusList model )

        Ok (ProgressEvent progress) ->
            ( { model | progress = Just progress }, Cmd.none )

        Ok (ImagesEvent images) ->
            ( { model | images = images }, Cmd.none )

        Ok (PinActionEvent actionId) ->
            ( { model | pinned = Just actionId, missing = Nothing }, Cmd.none )

        Ok (ShowMissingEvent detail) ->
            ( { model | missing = Just detail }, Cmd.none )

        Ok (ShowContextEvent context) ->
            ( showContext context model, Cmd.none )

        Ok (CelebrateEvent celebration) ->
            let
                count =
                    model.celebrationCount + 1

                -- Long enough to read; an image is given a little longer to look at.
                shown =
                    if celebration.image /= Nothing then
                        9000

                    else if celebration.big || celebration.memory /= Nothing then
                        7000

                    else
                        4000
            in
            ( { model | celebration = Just celebration, celebrationCount = count }
            , Process.sleep shown |> Task.perform (\_ -> CelebrationOver count)
            )

        Ok (Replied outcome) ->
            let
                ( pending, requests ) =
                    Host.resolve outcome.requestId model.requests

                next =
                    { model | requests = requests }
            in
            case ( outcome.result, Maybe.withDefault IgnoreReply pending ) of
                ( Ok resultValue, CreateSavedView ) ->
                    case Decode.decodeValue Decode.string resultValue of
                        Ok name ->
                            createSavedView name next

                        Err _ ->
                            ( next, Cmd.none )

                ( Ok _, RankActions actionIds ) ->
                    -- Written. The snapshot that follows is the truth, even if it differs from what was shown.
                    ( { next
                        | optimisticRanks =
                            List.foldl (\actionId ranks -> Dict.update actionId (Maybe.map (\rank -> { rank | confirmed = True })) ranks)
                                next.optimisticRanks
                                actionIds
                      }
                    , Cmd.none
                    )

                ( Ok _, MoveAction actionId _ ) ->
                    -- Written. The snapshot that follows is the truth, even if it differs from what was shown.
                    ( { next | optimistic = Dict.update actionId (Maybe.map (\move -> { move | confirmed = True })) next.optimistic }, Cmd.none )

                ( Ok _, _ ) ->
                    ( next, Cmd.none )

                ( Err message, RankActions actionIds ) ->
                    ( { next | optimisticRanks = List.foldl Dict.remove next.optimisticRanks actionIds, fatalError = Just message }, Cmd.none )

                ( Err message, MoveAction actionId _ ) ->
                    ( { next | optimistic = Dict.remove actionId next.optimistic, fatalError = Just message }, Cmd.none )

                ( Err message, _ ) ->
                    ( { next | fatalError = Just message }, Cmd.none )

        Err error ->
            ( { model | fatalError = Just (Decode.errorToString error) }, Cmd.none )


{-| An Action as the board draws it: with the status and priority of moves the
host has not written yet.
-}
effectiveAction : Model -> Action -> Action
effectiveAction model action =
    { action
        | status = Dict.get action.id model.optimistic |> Maybe.map .status |> Maybe.withDefault action.status
        , priority =
            case Dict.get action.id model.optimisticRanks of
                Just rank ->
                    Just rank.priority

                Nothing ->
                    action.priority
    }


rankLanded : ActionId -> PendingRank -> Snapshot -> Bool
rankLanded actionId rank snapshot =
    Data.findAction actionId snapshot.actions
        |> Maybe.map (\action -> action.priority == Just rank.priority)
        |> Maybe.withDefault True


{-| "1 needs", "3 need".
-}
verbEnding : Int -> String
verbEnding count =
    if count == 1 then
        "s"

    else
        ""


{-| True once the vault agrees with a move the board already drew.
-}
converged : ActionId -> ActionStatus -> Snapshot -> Bool
converged actionId status snapshot =
    Data.findAction actionId snapshot.actions
        |> Maybe.map (\action -> action.status == status)
        |> Maybe.withDefault True



-- VIEW


view : Model -> Html Msg
view model =
    case model.fatalError of
        Just error ->
            div [ class "dg-view dg-board-view" ]
                [ div [ class "dg-panel dg-error" ] [ text ("Elm adapter error: " ++ error) ]
                , boardOrMissing model
                ]

        Nothing ->
            boardOrMissing model


boardOrMissing : Model -> Html Msg
boardOrMissing model =
    case model.missing of
        Just detail ->
            missingView model detail

        Nothing ->
            boardView model


boardView : Model -> Html Msg
boardView model =
    let
        groups =
            buildGroups model

        today =
            todayActions model

        pinned =
            pinnedAction model

        -- What is on screen: the pinned Action counts once, also when the view holds it too.
        onScreen =
            (groups |> List.concatMap .actions |> List.filter (not << isPinned pinned)) ++ Ui.maybeList pinned identity

        -- What the ribbon dot counts, against what the current view shows of it.
        needing =
            model.snapshot.actions |> List.map (effectiveAction model) |> List.filter (Data.needsAttention model.snapshot.today) |> List.length

        needingShown =
            onScreen ++ today |> List.filter (Data.needsAttention model.snapshot.today) |> List.length

        -- Open Actions in focus, against those this view shows.
        inFocus =
            model.snapshot.actions |> List.map (effectiveAction model) |> List.filter Data.inFocus |> List.length

        inFocusShown =
            onScreen |> List.filter Data.inFocus |> List.length

        -- Stars on Actions, which "Clear focus" takes off; a Project keeps its own.
        anyStarred =
            List.any .focus model.snapshot.actions

        attentionSwitch =
            if needing > 0 || model.attentionOnly then
                -- The way to the cards the ribbon dot is about: pressed, the board shows only them.
                button
                    [ classList [ ( "dg-attention-summary", True ), ( "is-active", model.attentionOnly ) ]
                    , attribute "aria-pressed" (Ui.boolAttribute model.attentionOnly)
                    , onClick ToggleAttentionOnly
                    ]
                    (span [ class "dg-attention-dot", attribute "aria-hidden" "true" ] []
                        :: (if model.attentionOnly then
                                summaryText needing
                                    ("need" ++ verbEnding needing ++ " attention")
                                    " · Show all"

                            else
                                summaryText needing
                                    ("need" ++ verbEnding needing ++ " attention")
                                    ((if needingShown < needing then
                                        " · " ++ String.fromInt (needing - needingShown) ++ " not in this view"

                                      else
                                        ""
                                     )
                                        ++ " · Show them"
                                    )
                           )
                    )

              else
                text ""

        focusSwitch =
            if anyStarred || inFocus > 0 || model.focusOnly then
                -- Pressed, the board shows only the Actions in focus, until pressed again.
                button
                    [ classList [ ( "dg-focus-summary", True ), ( "is-active", model.focusOnly ) ]
                    , attribute "aria-pressed" (Ui.boolAttribute model.focusOnly)
                    , onClick ToggleFocusOnly
                    ]
                    (span [ attribute "aria-hidden" "true" ] [ text "★" ]
                        :: (if model.focusOnly then
                                summaryText inFocus
                                    "in focus"
                                    ((if inFocusShown < inFocus then
                                        " · " ++ String.fromInt (inFocus - inFocusShown) ++ " not in this view"

                                      else
                                        ""
                                     )
                                        ++ " · Show all"
                                    )

                            else
                                summaryText inFocus "in focus" " · Show only them"
                           )
                    )

              else
                text ""

        quickWinsToggle =
            button
                [ classList [ ( "dg-quick-wins-toggle", True ), ( "is-active", model.quickWins ) ]
                , attribute "aria-pressed" (Ui.boolAttribute model.quickWins)
                , onClick ToggleQuickWins
                ]
                [ text
                    (if model.quickWins then
                        "Quick wins · Show the board"

                     else
                        "Quick wins"
                    )
                ]

        -- What isn't needed all the time: under More, or in Quick wins' own bar, which has no More.
        occasional =
            [ Ui.maybeView model.progress (progressSummary model)
            , if anyStarred then
                button [ class "dg-focus-clear dg-flat-button", onClick (Send IgnoreReply Command.ClearFocus) ] [ text "Clear focus" ]

              else
                text ""
            , button [ onClick (Send IgnoreReply Command.OpenInbox) ] [ text "Open Inbox" ]
            ]

        always =
            [ attentionSwitch
            , focusSwitch
            , button [ class "dg-quick-capture dg-bar-end", onClick (Send IgnoreReply Command.QuickCapture) ] [ text "Quick Capture" ]
            , button [ class "mod-cta dg-bar-new", onClick (Send IgnoreReply (Command.NewActionModal Nothing)) ] [ text "New Action" ]
            ]
    in
    div [ classList [ ( "dg-view dg-board-view", True ), ( "is-controls-open", model.controlsOpen ), ( "is-quick-wins", model.quickWins ), ( "has-today-inside", not model.quickWins && List.any (\group -> not (List.isEmpty (todayInside groups model group))) groups ) ] ]
        ([ div [ class "dg-toolbar dg-one-bar" ]
            (if model.quickWins then
                quickWinsToggle :: occasional ++ always

             else
                toolbar model
                    ++ always
                    ++ [ div [ class "dg-more-controls" ]
                            (savedViewControls model
                                ++ layoutControls model
                                ++ quickWinsToggle
                                :: button [ onClick (ShowMissing (Just (firstMissing model))) ] [ text "Missing details" ]
                                :: occasional
                            )
                       ]
            )
         , Ui.issuesView (\path -> Send IgnoreReply (Command.OpenFile path)) model.snapshot.issues
         , if model.progressOpen then
            Ui.maybeView model.progress (progressPanel model)

           else
            text ""
         ]
            ++ (if model.quickWins then
                    [ pinnedView model pinned, todayView model today, quickWinsView model ]

                else
                    [ Ui.maybeView model.here hereView
                    , div [ class "dg-board-refinements" ]
                        [ if model.filterOpen then
                            filterPanel model

                          else
                            text ""
                        , filterChips model
                        ]
                    , pinnedView model pinned
                    , todayView model today
                    , div [ classList [ ( "dg-board", True ), ( "is-single-column", List.length groups == 1 ), ( "is-work-first", isWorkFirst groups ) ], attribute "role" "list" ]
                        (if List.isEmpty groups then
                            [ if model.attentionOnly then
                                Ui.emptyState Ui.Calm "Nothing needs attention" "Nothing is overdue and no follow-up is due. Enjoy the quiet."

                              else if model.focusOnly then
                                Ui.emptyState Ui.Star "Nothing in focus here" "Press F on a card, or use its menu, to put one in focus. A Project in focus brings its next step."

                              else
                                Ui.emptyState Ui.Searching "No Actions match this view" "Try fewer filters, or another saved view."
                            ]

                         else
                            groups
                                |> List.map (\group -> { group | actions = List.filter (not << isPinned pinned) group.actions })
                                |> columnsView model
                        )
                    , if isWorkFirst groups then
                        text ""

                      else
                        legend
                    ]
               )
            ++ [ Ui.maybeView model.progress (doneTodayView model)
               , celebrationView model

               -- New Action within the thumb's reach; shown only on a phone, whose bar has no room for New Action.
               , button [ class "mod-cta dg-fab", onClick (Send IgnoreReply (Command.NewActionModal Nothing)) ]
                    (Ui.iconLabel "+" "New Action")
               ]
        )


{-| Whether Next is the main list with the other statuses beside it, where the pane is wide
enough (`.is-work-first` in the styles). Otherwise every column is as wide as the next.
-}
isWorkFirst : List Group -> Bool
isWorkFirst groups =
    List.length groups > 1 && List.any (\group -> group.key == StatusGroup ActionStatus.Next) groups


columnsView : Model -> List Group -> List (Html Msg)
columnsView model groups =
    if isWorkFirst groups then
        let
            ( work, beside ) =
                List.partition (\group -> group.key == StatusGroup ActionStatus.Next) groups
        in
        -- Where the pane is narrow, the side is no box of its own and its columns follow Next's.
        List.map (groupView model groups) work
            ++ [ div [ class "dg-board-aside", id asideId ] (List.map (groupView model groups) beside ++ [ legend ]) ]

    else
        List.map (groupView model groups) groups


asideId : String
asideId =
    "dg-board-aside"


searchId : String
searchId =
    "dg-board-search"


legend : Html msg
legend =
    Ui.keyLegend
        [ ( "↑↓", "Move" )
        , ( "←→", "Other list" )
        , ( "/", "Search" )
        , ( "D", "Done" )
        , ( "N", "Next" )
        , ( "W", "Waiting" )
        , ( "C", "Calendar" )
        , ( "X", "Cancel" )
        , ( "F", "Focus" )
        , ( "E", "Edit" )
        , ( "P", "Open Project" )
        ]


{-| Today's Calendar Actions as the first cards of the Calendar list, where that stands beside
Next. In every other layout the strip above the columns has them; the styles show one of the two.
-}
todayInside : List Group -> Model -> Group -> List Action
todayInside groups model group =
    if group.key == StatusGroup ActionStatus.Scheduled && isWorkFirst groups then
        todayActions model

    else
        []


{-| A bar switch's text: how many, what it is about, then the rest (what is outside the view,
what pressing does). The bar leaves out the rest, and on a phone it shows only the number
beside the switch's mark, so that More fits on the same line.
-}
summaryText : Int -> String -> String -> List (Html Msg)
summaryText count about rest =
    [ text (String.fromInt count)
    , span [ class "dg-summary-about" ] [ text (" " ++ about) ]
    , span [ class "dg-summary-rest" ] [ text rest ]
    ]


{-| What got done today, kept in sight at the foot of the board: a Done card leaves its column,
so by the evening the day's work would otherwise be invisible. One line counts it by context, as
titles are too long to say anything there; pressed, it lists them in full, and each opens its note.
-}
doneTodayView : Model -> Progress -> Html Msg
doneTodayView model progress =
    let
        groups =
            doneByContext progress.doneToday

        label context =
            context |> Maybe.map Ui.contextLabel |> Maybe.withDefault [ text "No context" ]
    in
    if List.isEmpty progress.doneToday then
        text ""

    else
        section [ classList [ ( "dg-done-today", True ), ( "is-open", model.doneTodayOpen ) ], attribute "aria-labelledby" "dg-done-today-heading" ]
            [ if model.doneTodayOpen then
                div [ id "dg-done-today-list", class "dg-done-today-list" ]
                    [ div [ class "dg-done-today-columns" ]
                        (List.map
                            (\( context, actions ) ->
                                div [ class "dg-done-today-group" ]
                                    [ h3 [] (label context)
                                    , ul [] (List.map doneTodayItem actions)
                                    ]
                            )
                            groups
                        )
                    ]

              else
                text ""
            , button
                [ class "dg-done-today-bar"
                , Ui.flat
                , attribute "aria-expanded" (Ui.boolAttribute model.doneTodayOpen)
                , attribute "aria-controls" "dg-done-today-list"
                , onClick ToggleDoneToday
                ]
                [ span [ id "dg-done-today-heading", class "dg-done-today-heading" ]
                    [ text ("✓ Done today · " ++ String.fromInt (List.length progress.doneToday)) ]
                , span [ class "dg-done-today-counts" ]
                    (List.map
                        (\( context, actions ) ->
                            span [ class "dg-chip" ]
                                (label context ++ [ span [ class "dg-done-today-count" ] [ text (" " ++ String.fromInt (List.length actions)) ] ])
                        )
                        groups
                    )
                , span [ class "dg-done-today-toggle", attribute "aria-hidden" "true" ]
                    [ text
                        (if model.doneTodayOpen then
                            "▾"

                         else
                            "▸"
                        )
                    ]
                ]
            ]


doneTodayItem : FinishedToday -> Html Msg
doneTodayItem action =
    li []
        [ button [ class "dg-done-today-title", Ui.flat, onClick (Send IgnoreReply (Command.OpenFile action.path)) ]
            [ span [ class "dg-done-today-check", attribute "aria-hidden" "true" ] [ text "✓" ]
            , span [] [ text action.title ]
            ]
        ]


{-| By context, the one with the most done first and those without a context last.
-}
doneByContext : List FinishedToday -> List ( Maybe String, List FinishedToday )
doneByContext actions =
    let
        contexts =
            List.foldr
                (\action found ->
                    if List.member action.context found then
                        found

                    else
                        action.context :: found
                )
                []
                actions
    in
    contexts
        |> List.map (\context -> ( context, List.filter (\action -> action.context == context) actions ))
        |> List.sortBy
            (\( context, done ) ->
                ( if context == Nothing then
                    1

                  else
                    0
                , negate (List.length done)
                , Maybe.withDefault "" context
                )
            )


{-| The bar's start: the saved-view picker, search, Filter and More. Everything used less
often sits in `.dg-more-controls`, shown while More is open. A phone's bar leaves out search
and Filter too, so its More tells how many of them are on.
-}
toolbar : Model -> List (Html Msg)
toolbar model =
    let
        refinements =
            List.length (activeRefinements model)
                + (if String.isEmpty (String.trim model.search) then
                    0

                   else
                    1
                  )
    in
    [ div [ class "dg-view-picker" ]
        [ Ui.labelled "Saved view"
            (select [ onInput SelectSavedView ]
                (option [ value "", selected (model.activeViewId == Nothing) ] [ text "Board" ]
                    :: List.map
                        (\saved -> option [ value saved.id, selected (model.activeViewId == Just saved.id) ] [ text saved.name ])
                        model.snapshot.settings.savedViews
                )
            )
        ]
    , input [ type_ "search", id searchId, placeholder "Search Actions or Projects", value model.search, onInput SearchChanged, Keys.onSearchKey SearchKey ] []
    , button
        [ classList [ ( "is-active", model.filterOpen ) ]
        , attribute "aria-expanded" (Ui.boolAttribute model.filterOpen)
        , onClick ToggleFilters
        ]
        [ text
            (case activeRefinements model of
                [] ->
                    "Filter"

                named ->
                    "Filter: " ++ String.join ", " named
            )
        ]
    , Ui.moreToggle { open = model.controlsOpen, active = refinements } ToggleControls
    ]


layoutControls : Model -> List (Html Msg)
layoutControls model =
    [ Ui.labelled "Columns"
        (choices []
            groupByKey
            SetGroupBy
            model.configuration.groupBy
            (List.map (\groupBy -> ( groupBy, "Columns: " ++ Settings.groupByLabel groupBy ))
                [ GroupByStatus, GroupByProject, GroupByContext, GroupByMode, GroupByEnergy, GroupByEstimate ]
            )
        )
    , Ui.labelled "Sections"
        (choices []
            (Maybe.map groupByKey >> Maybe.withDefault "none")
            SetSections
            model.configuration.sections
            (( Nothing, "Sections: None" )
                :: ([ GroupByStatus, GroupByProject, GroupByContext, GroupByMode, GroupByEnergy, GroupByEstimate ]
                        |> List.filter ((/=) model.configuration.groupBy)
                        |> List.map (\field -> ( Just field, "Sections: " ++ Settings.groupByLabel field ))
                   )
            )
        )
    , Ui.labelled "Sort by"
        (choices []
            sortFieldKey
            SetSortField
            model.configuration.sort.field
            (List.map (\field -> ( field, "Sort: " ++ Settings.sortFieldLabel field ))
                [ SortByManual, SortByCreated, SortByDue, SortByTitle, SortByProject ]
            )
        )
    , button [ onClick ReverseSort ]
        (Ui.iconLabel
            (case model.configuration.sort.direction of
                Ascending ->
                    "↑"

                Descending ->
                    "↓"
            )
            "Reverse sort"
        )
    ]


{-| Managing a saved view is occasional, so it is under More. On the unsaved Board, saving
always means naming a new view.
-}
savedViewControls : Model -> List (Html Msg)
savedViewControls model =
    let
        saveAs =
            button [ onClick SaveViewAs ] [ text "Save as new view…" ]
    in
    case model.activeViewId |> Maybe.andThen (Settings.findSavedView model.snapshot.settings.savedViews) of
        Just saved ->
            [ button [ onClick SaveView ] [ text ("Save changes to “" ++ saved.name ++ "”") ]
            , saveAs
            , button [ class "dg-quiet-danger", onClick DeleteView ] [ text "Delete view" ]
            ]

        Nothing ->
            [ saveAs ]


{-| What changes which Actions the board shows beyond search, named for the Filter button.
A list of columns only counts when it leaves one out: the default view names every one.
-}
activeRefinements : Model -> List String
activeRefinements model =
    let
        columnsHidden =
            case model.configuration.visibleColumns of
                AllColumns ->
                    False

                OnlyColumns shown ->
                    List.any (\key -> not (List.member (groupKeyString key) shown)) (columnCandidates model)
    in
    List.filterMap identity
        [ case List.length model.configuration.filters of
            0 ->
                Nothing

            count ->
                Just (Ui.plural count "filter")
        , if model.allProjects then
            Just "inactive Projects"

          else
            Nothing
        , if columnsHidden then
            Just "some columns"

          else
            Nothing
        ]


{-| Everything that narrows the board, in one place: which Projects count, the
filters, and which columns show.
-}
filterPanel : Model -> Html Msg
filterPanel model =
    div [ class "dg-filter-panel" ]
        [ div [ class "dg-panel" ]
            [ span [ class "dg-panel-label" ] [ text "Projects" ]
            , label [ class "dg-toolbar-toggle" ]
                [ input [ type_ "checkbox", checked model.allProjects, onCheck ToggleAllProjects ] [], span [] [ text "Include inactive Projects" ] ]
            ]
        , filterBuilder model
        , columnPicker model
        ]


{-| A `select` over a union: the options are the union's values, and a choice can
only ever be one of them.
-}
choices : List (Html.Attribute msg) -> (a -> String) -> (a -> msg) -> a -> List ( a, String ) -> Html msg
choices attributes toKey toMessage current options =
    select
        (value (toKey current)
            :: onInput (\raw -> List.filter (\( candidate, _ ) -> toKey candidate == raw) options |> List.head |> Maybe.map (Tuple.first >> toMessage) |> Maybe.withDefault (toMessage current))
            :: attributes
        )
        (List.map (\( candidate, label ) -> option [ value (toKey candidate) ] [ text label ]) options)


filterBuilder : Model -> Html Msg
filterBuilder model =
    let
        draft =
            model.draft
    in
    div [ class "dg-panel dg-filter-builder" ]
        [ span [ class "dg-panel-label" ] [ text "Add filter" ]
        , choices []
            filterFieldKey
            SetFilterField
            draft.field
            [ ( FieldStatus, "Status" )
            , ( FieldProject, "Project" )
            , ( FieldContext, "Context" )
            , ( FieldMode, "Mode" )
            , ( FieldEnergy, "Energy" )
            , ( FieldEstimate, "Estimate" )
            , ( FieldArea, "Area" )
            , ( FieldDue, "Due date" )
            ]
        , if draft.field == FieldDue then
            text ""

          else
            choices [] operatorKey SetFilterOperator draft.operator [ ( Is, "is" ), ( IsNot, "is not" ) ]
        , if draft.field == FieldDue then
            text ""

          else
            select [ value draft.value, onInput SetFilterValue ]
                (List.map (\( key, name ) -> option [ value key ] [ text name ]) (filterValues model))
        , if draft.field == FieldDue then
            dueControls model

          else
            text ""
        , button [ class "mod-cta", onClick AddFilter ] [ text "Add filter" ]
        ]


dueControls : Model -> Html Msg
dueControls model =
    span []
        [ choices []
            dueOperatorKey
            SetDueOperator
            model.draft.dueOperator
            [ ( OpBefore, "before" )
            , ( OpOnOrBefore, "on or before" )
            , ( OpAfter, "after" )
            , ( OpOnOrAfter, "on or after" )
            , ( OpWithinNextDays, "within next days" )
            , ( OpIsEmpty, "is empty" )
            , ( OpIsNotEmpty, "is not empty" )
            ]
        , if List.member model.draft.dueOperator [ OpIsEmpty, OpIsNotEmpty ] then
            text ""

          else
            input
                [ type_
                    (if model.draft.dueOperator == OpWithinNextDays then
                        "number"

                     else
                        "date"
                    )
                , value model.draft.dueValue
                , onInput SetDueValue
                ]
                []
        ]


filterChips : Model -> Html Msg
filterChips model =
    if List.isEmpty model.configuration.filters then
        text ""

    else
        div [ class "dg-filter-chips" ]
            (List.indexedMap
                (\index filter -> button [ class "dg-chip", onClick (RemoveFilter index) ] [ text (describeFilter model filter ++ " ×") ])
                model.configuration.filters
            )


columnPicker : Model -> Html Msg
columnPicker model =
    let
        candidates =
            columnCandidates model

        visible =
            case model.configuration.visibleColumns of
                AllColumns ->
                    List.map groupKeyString candidates

                OnlyColumns columns ->
                    columns
    in
    div [ class "dg-panel dg-column-picker" ]
        (span [ class "dg-panel-label" ] [ text "Columns" ]
            :: List.map
                (\key ->
                    label []
                        [ input
                            [ type_ "checkbox"
                            , checked (List.member (groupKeyString key) visible)
                            , onCheck (\_ -> ToggleColumn key)
                            ]
                            []
                        , text (" " ++ groupLabel model key)
                        ]
                )
                candidates
        )


groupView : Model -> List Group -> Group -> Html Msg
groupView model groups group =
    let
        today =
            todayInside groups model group

        columnKey =
            groupKeyString group.key

        count =
            List.length group.actions

        -- Done holds everything ever finished, so beside Next it is one line until opened.
        folds =
            group.key == StatusGroup ActionStatus.Done && isWorkFirst groups

        name =
            span [] [ text (groupLabel model group.key) ]

        dropAttributes =
            case ( model.configuration.groupBy, group.key ) of
                ( GroupByStatus, StatusGroup status ) ->
                    if status == ActionStatus.Cancelled then
                        []

                    else
                        [ Ui.preventDefaultOn "dragover" DragOver, Ui.preventDefaultOn "drop" (DropOn status) ]

                _ ->
                    []
    in
    section
        (classList [ ( "dg-column", True ), ( "is-folded", folds && not model.doneOpen ) ] :: attribute "data-column" columnKey :: dropAttributes)
        [ header [ class "dg-column-header" ]
            [ name
            , if folds then
                button
                    [ class "dg-column-fold dg-flat-button"
                    , attribute "aria-expanded" (Ui.boolAttribute model.doneOpen)
                    , onClick ToggleDoneColumn
                    ]
                    [ span [ attribute "aria-hidden" "true" ]
                        [ text
                            (if model.doneOpen then
                                "▾ "

                             else
                                "▸ "
                            )
                        ]
                    , name
                    ]

              else
                text ""
            , span [ class "dg-column-counts" ]
                [ readingLimitButton model group.key
                , case List.length (List.filter (Data.needsAttention model.snapshot.today) group.actions) of
                    0 ->
                        text ""

                    needing ->
                        span [ class "dg-column-attention" ]
                            [ span [ class "dg-attention-dot", attribute "aria-hidden" "true" ] []
                            , text (String.fromInt needing)
                            , Ui.srOnly " need attention,"
                            ]
                , if List.isEmpty today then
                    span [] [ text (String.fromInt count) ]

                  else
                    span []
                        [ span [ class "dg-beside-today" ] [ text (String.fromInt count) ]
                        , span [ class "dg-today-inside" ] [ text (String.fromInt (count + List.length today)) ]
                        ]
                ]
            ]
        , div [ class "dg-card-list" ]
            ((if List.isEmpty today then
                []

              else
                section [ class "dg-board-section dg-today-inside" ]
                    (sectionHeading "Today" [] (List.length today) :: List.map (cardView model columnKey) today)
                    :: (if count > 0 && model.configuration.sections == Nothing then
                            [ div [ class "dg-today-inside" ] [ sectionHeading "Later" [] count ] ]

                        else
                            []
                       )
             )
                ++ (case model.configuration.sections of
                        Nothing ->
                            List.map (cardView model columnKey) group.actions

                        Just field ->
                            List.map (sectionView model columnKey) (sectionsOf model field group.actions)
                   )
            )
        ]


{-| One section of a column: a heading with its count, then its cards in the
column's order.
-}
sectionView : Model -> String -> ( GroupKey, List Action ) -> Html Msg
sectionView model columnKey ( key, actions ) =
    section [ class "dg-board-section" ]
        (sectionHeading (groupLabel model key) [ readingLimitButton model key ] (List.length actions)
            :: List.map (cardView model columnKey) actions
        )


sectionHeading : String -> List (Html Msg) -> Int -> Html Msg
sectionHeading name controls count =
    h3 [ class "dg-board-section-heading" ]
        (span [] [ text name ] :: controls ++ [ span [ class "dg-board-section-count" ] [ text (String.fromInt count) ] ])


{-| On the reading list's column or section, once it holds more than `readingListKeep` Next
Actions: cancels all but the newest, after the host asks (`src/domain/reading-list.ts` has the
rule). It counts every such Action, not only those the view shows, since the host cancels them all.
-}
readingLimitButton : Model -> GroupKey -> Html Msg
readingLimitButton model key =
    let
        readingContext =
            String.trim model.snapshot.settings.readingContext

        over =
            model.snapshot.actions
                |> List.filter (\action -> action.status == ActionStatus.Next && not action.focus && isReading model action)
                |> List.length
                |> (\count -> count - readingListKeep)
    in
    if key == ContextGroup (Just readingContext) && over > 0 then
        button [ class "dg-reading-limit dg-flat-button", onClick (Send IgnoreReply Command.LimitReadingList) ]
            [ text ("Keep newest " ++ String.fromInt readingListKeep) ]

    else
        text ""


{-| On the reading list: in the reading context (`feeds.readingContext`).
-}
isReading : Model -> Action -> Bool
isReading model action =
    let
        readingContext =
            String.trim model.snapshot.settings.readingContext
    in
    readingContext /= "" && Maybe.map String.trim action.context == Just readingContext


{-| "Skip" on an open reading card: the other way a reading Action ends besides Done.
-}
skipButton : Model -> Action -> Html Msg
skipButton model action =
    if ActionStatus.isOpen action.status && isReading model action then
        button [ class "dg-card-skip", onClick (CancelCard action.id) ]
            [ text "Skip"
            , Ui.srOnly (": " ++ action.title)
            ]

    else
        text ""


{-| `READING_LIST_KEEP` in `src/domain/reading-list.ts`: change both together.
-}
readingListKeep : Int
readingListKeep =
    5


{-| A column's Actions split by another field, keeping the column's order inside
each section. Statuses and energy follow their natural order; projects and
contexts and modes are alphabetical, with the empty section last.
-}
sectionsOf : Model -> GroupBy -> List Action -> List ( GroupKey, List Action )
sectionsOf model field actions =
    let
        keys =
            actions
                |> List.map (groupKeyOf field)
                |> List.foldl
                    (\key found ->
                        if List.member key found then
                            found

                        else
                            found ++ [ key ]
                    )
                    []
                |> List.sortBy (sectionRank model)
    in
    List.map (\key -> ( key, List.filter (\action -> groupKeyOf field action == key) actions )) keys


sectionRank : Model -> GroupKey -> ( Int, String )
sectionRank model key =
    let
        indexIn list value =
            list |> List.indexedMap Tuple.pair |> List.filter (\( _, candidate ) -> candidate == value) |> List.head |> Maybe.map Tuple.first |> Maybe.withDefault 99

        alphabetical isEmpty =
            if isEmpty then
                ( 1, "" )

            else
                ( 0, String.toLower (groupLabel model key) )
    in
    case key of
        StatusGroup status ->
            ( indexIn ActionStatus.all status, "" )

        EnergyGroup energy ->
            ( indexIn [ Just Energy.Low, Nothing, Just Energy.High ] energy, "" )

        EstimateGroup estimate ->
            -- Shortest first, and no estimate last.
            ( indexIn (List.map Just Estimate.all ++ [ Nothing ]) estimate, "" )

        ProjectGroup projectId ->
            alphabetical (projectId == Nothing)

        ContextGroup context ->
            alphabetical (context == Nothing)

        ModeGroup mode ->
            alphabetical (mode == Nothing)


{-| A card on a column: dragged, and worked with single keys.
-}
cardView : Model -> String -> Action -> Html Msg
cardView model columnKey action =
    article
        [ classList (( "is-drop-before", model.priorityDropTarget == Just action.id ) :: cardClasses model action)
        , attribute "role" "listitem"
        , attribute "data-card" action.id
        , id (cardDomId action.id)
        , tabindex 0
        , draggable "true"
        , on "dragstart" (Decode.succeed (DragStarted action.id))
        , on "dragend" (Decode.succeed DragEnded)
        , custom "dragover" (Decode.succeed { message = DragOverCard action.id, stopPropagation = True, preventDefault = True })
        , custom "drop" (Decode.succeed { message = DropBefore action.id, stopPropagation = True, preventDefault = True })
        , Keys.onRowKey (cardDomId action.id) (CardKey action.id)
        , Html.Events.onFocus (CardFocused columnKey action.id)
        ]
        (cardContent model action)


{-| How a card looks, on the board and in Quick wins.
-}
cardClasses : Model -> Action -> List ( String, Bool )
cardClasses model action =
    [ ( "dg-card", True )
    , ( "is-follow-up-due", Data.isFollowUpDue model.snapshot.today action )
    , ( "needs-attention", Data.needsAttention model.snapshot.today action )
    , ( "is-done", action.status == ActionStatus.Done )
    , ( "is-finishing", List.member action.id model.finishing )
    , ( "dg-in-focus", Data.inFocus action )
    ]


cardContent : Model -> Action -> List (Html Msg)
cardContent model action =
    let
        -- The Projects from the top down; the Action's own has its status symbol, on the last line.
        projectLevels =
            action.projectId
                |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects)
                |> Maybe.map
                    (\project ->
                        Hierarchy.lineage model.snapshot.projects project
                            |> List.map
                                (\level ->
                                    if level.id == project.id then
                                        { level | title = withStatusSymbol model project.id level.title }

                                    else
                                        level
                                )
                    )

        overdue =
            Maybe.map (\due -> due < model.snapshot.today && action.status /= ActionStatus.Done) action.due
                |> Maybe.withDefault False

        followUp =
            if action.status == ActionStatus.Waiting then
                action.followUp

            else
                Nothing

        -- The step of a Project in focus has the star before the Project's name instead.
        starred =
            action.focus && ActionStatus.isOpen action.status

        ( scheduleState, schedule ) =
            if Agenda.isToday (agendaClock model) action then
                todayMoment model action |> Tuple.mapSecond Just

            else
                ( "", Data.scheduleText model.snapshot.today action )
    in
    [ div [ class "dg-card-title-row" ]
        [ Ui.labelled
            ((if action.status == ActionStatus.Done then
                "Reopen "

              else
                "Mark done: "
             )
                ++ action.title
            )
            (input
                [ type_ "checkbox"
                , class "dg-card-done"
                , checked (action.status == ActionStatus.Done || List.member action.id model.finishing)
                , onCheck (ToggleDone action.id)
                ]
                []
            )
        , if Data.needsAttention model.snapshot.today action then
            span [ class "dg-attention-dot" ] [ Ui.srOnly "Needs attention:" ]

          else
            text ""
        , span [ class "dg-card-title dg-action-card-title" ] (titleLinks action)
        , Ui.focusBadge starred
        , -- In a wide list the due date stands at the end of the row, where dates line up.
          Ui.maybeView action.due
            (\due ->
                span [ class "dg-card-due-end" ]
                    [ Ui.dueDate overdue
                        (if due == model.snapshot.today then
                            "Due today"

                         else
                            "Due " ++ Date.display due
                        )
                    ]
            )
        , -- Only the wide list shows it; elsewhere the styles leave it out, and it isn't loaded.
          Ui.maybeView (action.projectId |> Maybe.andThen (\projectId -> Dict.get projectId model.images))
            (\url -> span [ class "dg-card-picture" ] [ Ui.picture "" url ])
        , skipButton model action
        , button
            [ class "dg-icon-button dg-flat-button"
            , Ui.onPointer (\x y -> Send IgnoreReply (actionMenu x y model action))
            ]
            (Ui.iconLabel "•••" ("Actions for " ++ action.title))
        ]
    , case ( action.projectId, projectLevels ) of
        ( Just projectId, Just levels ) ->
            button [ class "dg-project-link dg-flat-button", onClick (Send IgnoreReply (Command.ShowProject projectId)) ]
                (Ui.projectLines levels)

        ( Just _, Nothing ) ->
            span [ class "dg-missing" ] [ text "Missing project" ]

        ( Nothing, _ ) ->
            text ""
    , div [ class "dg-card-meta" ]
        [ Ui.maybeView action.context (\context -> span [ class "dg-card-context" ] (Ui.contextLabel context))
        , Ui.maybeView schedule (\when -> span [ class ("dg-card-schedule " ++ scheduleState) ] [ span [ attribute "aria-hidden" "true" ] [ text "🗓 " ], text when ])
        , Ui.maybeView action.mode Mode.badge
        , Ui.maybeView action.energy Energy.badge
        , Ui.maybeView action.estimate Estimate.badge
        , Ui.maybeView action.due
            (\due -> span [ class "dg-card-due" ] [ Ui.dueDate overdue (Date.display due) ])
        , if action.status == ActionStatus.Waiting then
            span [] [ text ("Waiting since " ++ (Maybe.map Date.display action.waitingSince |> Maybe.withDefault "—")) ]

          else
            text ""
        , if action.status == ActionStatus.Waiting then
            Ui.maybeView action.delegatedTo (\to -> span [ class "dg-card-delegated" ] [ text (Data.delegatedLabel to) ])

          else
            text ""
        , Ui.maybeView followUp (Ui.followUp model.snapshot.today)
        , Ui.maybeView (Ui.openFor { suggest = False } action) (\age -> span [] [ text age ])
        ]
    ]



-- PROGRESS


{-| What got done today, and the streak once it is two days long: a button that
opens the grid of recent days.
-}
progressSummary : Model -> Progress -> Html Msg
progressSummary model progress =
    let
        parts =
            [ if progress.today.done == 0 && progress.today.sittings == 0 then
                "Nothing done yet today"

              else
                "✓ " ++ String.fromInt progress.today.done ++ " done today"
            , if progress.today.sittings > 0 then
                Ui.plural progress.today.sittings "Sitting"

              else
                ""
            , if progress.streak.days >= 2 then
                String.fromInt progress.streak.days ++ "-day streak"

              else
                ""
            ]
                |> List.filter ((/=) "")
    in
    button
        [ classList [ ( "dg-progress-summary", True ), ( "is-active", model.progressOpen ), ( "has-done", progress.today.done + progress.today.sittings > 0 ) ]
        , attribute "aria-expanded" (Ui.boolAttribute model.progressOpen)
        , attribute "aria-controls" "dg-progress-panel"
        , onClick ToggleProgress
        ]
        [ text (String.join " · " parts) ]


{-| The last weeks, one column a week from Monday down, each day shaded by how
much got done. A day is a button: picked, the line below says what it held.
-}
progressPanel : Model -> Progress -> Html Msg
progressPanel model progress =
    let
        picked =
            model.pickedDay
                |> Maybe.andThen (\day -> List.filter (\entry -> entry.date == day) progress.days |> List.head)
                |> Maybe.withDefault progress.today

        streak =
            progress.streak

        weeks =
            Days.weeksOf progress.days
                |> (\all ->
                        if model.progressYear then
                            all

                        else
                            List.drop (List.length all - recentWeeks) all
                   )

        yearDone =
            List.sum (List.map .done progress.days)

        yearSittings =
            List.sum (List.map .sittings progress.days)

        rangeButton year label =
            button
                [ classList [ ( "dg-progress-range", True ), ( "is-active", model.progressYear == year ) ]
                , Ui.flat
                , attribute "aria-pressed" (Ui.boolAttribute (model.progressYear == year))
                , onClick (ShowProgressYear year)
                ]
                [ text label ]
    in
    section [ id "dg-progress-panel", classList [ ( "dg-progress-panel", True ), ( "is-year", model.progressYear ) ], attribute "aria-labelledby" "dg-progress-label" ]
        [ div [ class "dg-progress-head" ]
            [ span [ id "dg-progress-label", class "dg-progress-label" ] [ text "Done, day by day" ]
            , span [ class "dg-progress-ranges" ] [ rangeButton False "12 weeks", rangeButton True "Year" ]
            , span [ class "dg-progress-streak" ]
                [ text
                    ((if streak.days == 0 then
                        "No streak yet"

                      else
                        Ui.plural streak.days "day" ++ " in a row"
                     )
                        ++ " · "
                        ++ (if streak.restDaysLeft == 1 then
                                "1 rest day"

                            else
                                String.fromInt streak.restDaysLeft ++ " rest days"
                           )
                        ++ " left this week"
                    )
                ]
            ]
        , div [ class "dg-progress-grid" ]
            (List.concatMap
                (\week -> Days.monthLabel "dg-progress-month" week :: List.map (progressCell model progress.today.date) week)
                weeks
            )
        , p [ class "dg-progress-day", attribute "aria-live" "polite" ] [ text (Days.dayText progress.today.date picked) ]
        , if model.progressYear then
            p [ class "dg-progress-year" ]
                [ text ("In the last year: " ++ Ui.plural yearDone "Action" ++ " done, " ++ Ui.plural yearSittings "Sitting" ++ ".") ]

          else
            text ""
        , p [ class "dg-progress-hint" ]
            [ span [ class "dg-progress-legend", attribute "aria-hidden" "true" ]
                (text "Less "
                    :: List.map (\level -> span [ class ("dg-progress-cell is-level-" ++ String.fromInt level) ] []) [ 0, 1, 2, 3, 4 ]
                    ++ [ text " More" ]
                )
            , text "Counts Actions done and Sittings. Up to two days a week with nothing done don't break a streak."
            ]
        ]


{-| The weeks the grid shows unless asked for the year; the host sends a year of days.
-}
recentWeeks : Int
recentWeeks =
    12


progressCell : Model -> String -> DayProgress -> Html Msg
progressCell model today day =
    button
        [ classList
            [ ( "dg-progress-cell dg-flat-button", True )
            , ( "is-level-" ++ String.fromInt (Days.level day), True )
            , ( "is-today", day.date == today )
            , ( "is-picked", model.pickedDay == Just day.date )
            ]
        , attribute "aria-pressed" (Ui.boolAttribute (model.pickedDay == Just day.date))
        , onClick (PickDay day.date)
        ]
        [ Ui.srOnly (Days.dayText today day) ]



-- CELEBRATION


{-| A moment after an Action is ticked off: a check, how many today, and now and
then an image from the inspiration folder or something finished a while ago. The
region stays in the page so screen readers announce what appears in it.
-}
celebrationView : Model -> Html Msg
celebrationView model =
    div [ class "dg-celebration-region", attribute "role" "status" ]
        [ case model.celebration of
            Nothing ->
                text ""

            Just celebration ->
                div
                    [ classList [ ( "dg-celebration", True ), ( "is-big", celebration.big ), ( "has-image", celebration.image /= Nothing ) ]

                    -- A new one is a new element, so its animation plays again.
                    , attribute "data-count" (String.fromInt model.celebrationCount)
                    ]
                    [ span [ class "dg-celebration-check", attribute "aria-hidden" "true" ] [ text "✓" ]
                    , div [ class "dg-celebration-text" ]
                        [ strong [] [ text celebration.headline ]
                        , Ui.maybeView celebration.note (\note -> span [ class "dg-celebration-note" ] [ text note ])
                        , Ui.maybeView celebration.memory (\memory -> span [ class "dg-celebration-memory" ] [ text memory ])
                        ]
                    , Ui.maybeView celebration.image (\url -> img [ class "dg-celebration-image", src url, alt "" ] [])
                    , button [ class "dg-icon-button dg-flat-button dg-celebration-dismiss", onClick DismissCelebration ]
                        (Ui.iconLabel "×" "Dismiss")
                    ]
        ]



-- QUICK WINS


{-| The longest estimate, in minutes, that makes a Next Action a quick win.
-}
quickWinMinutes : Int
quickWinMinutes =
    15


{-| Something to finish in a spare moment: a Next Action of current work that
needs little energy or takes a quarter of an hour at most, and isn't marked as
needing much energy. `isQuickWin` in `src/domain/next-move.ts` copies this rule
for "What to do next?": change both together.
-}
isQuickWin : Model -> Action -> Bool
isQuickWin model action =
    let
        short =
            action.estimate |> Maybe.map (\minutes -> minutes <= quickWinMinutes) |> Maybe.withDefault False

        light =
            case action.energy of
                Just Energy.Low ->
                    True

                Just Energy.High ->
                    False

                _ ->
                    short
    in
    action.status == ActionStatus.Next && belongsToActiveProject model action && light


{-| Every quick win, whatever the view filters, with the contexts they need as
choices, and one tap each to finish.
-}
quickWinsView : Model -> Html Msg
quickWinsView model =
    let
        wins =
            model.snapshot.actions
                |> List.map (effectiveAction model)
                |> List.filter (isQuickWin model)
                |> List.sortWith
                    (\left right ->
                        case compare (Maybe.withDefault 999 left.estimate) (Maybe.withDefault 999 right.estimate) of
                            EQ ->
                                comparePriority left right

                            other ->
                                other
                    )
                |> Data.focusFirst

        contexts =
            wins
                |> List.map (.context >> Maybe.map String.trim >> Maybe.andThen nonEmpty)
                |> List.foldl
                    (\context counts ->
                        Dict.update (Maybe.withDefault "" context) (Maybe.withDefault 0 >> (+) 1 >> Just) counts
                    )
                    Dict.empty
                |> Dict.toList

        shown =
            case model.quickContext of
                Nothing ->
                    wins

                Just context ->
                    List.filter (\action -> (action.context |> Maybe.map String.trim |> Maybe.andThen nonEmpty) == context) wins

        chip pressed label msg =
            button
                [ classList [ ( "dg-quick-context", True ), ( "is-active", pressed ) ]
                , attribute "aria-pressed" (Ui.boolAttribute pressed)
                , onClick msg
                ]
                label
    in
    section [ class "dg-quick-wins", attribute "aria-labelledby" "dg-quick-wins-label" ]
        [ div [ class "dg-quick-wins-head" ]
            [ span [ id "dg-quick-wins-label", class "dg-quick-wins-label" ] [ text "Quick wins" ]
            , span [ class "dg-quick-wins-rule" ]
                [ text ("Next Actions with low energy (🪫) or " ++ String.fromInt quickWinMinutes ++ " minutes or less") ]
            ]
        , if List.length contexts > 1 then
            div [ class "dg-quick-contexts", attribute "role" "group", attribute "aria-labelledby" "dg-quick-wins-label" ]
                (chip (model.quickContext == Nothing) [ text ("All · " ++ String.fromInt (List.length wins)) ] (PickQuickContext Nothing)
                    :: List.map
                        (\( key, count ) ->
                            let
                                context =
                                    nonEmpty key
                            in
                            chip (model.quickContext == Just context)
                                (case context of
                                    Just name ->
                                        Ui.contextLabel name ++ [ text (" · " ++ String.fromInt count) ]

                                    Nothing ->
                                        [ text ("No context · " ++ String.fromInt count) ]
                                )
                                (PickQuickContext (Just context))
                        )
                        contexts
                )

          else
            text ""
        , if List.isEmpty shown then
            Ui.emptyState Ui.Seedling
                "No quick wins right now"
                ("A Next Action becomes one when it needs low energy or has an estimate of "
                    ++ String.fromInt quickWinMinutes
                    ++ " minutes or less."
                )

          else
            ul [ class "dg-quick-win-list" ]
                (shown |> List.filter (not << isPinned (pinnedAction model)) |> List.map (quickWinItem model))
        ]


quickWinItem : Model -> Action -> Html Msg
quickWinItem model action =
    li [ classList (( "dg-quick-win", True ) :: cardClasses model action) ] (cardContent model action)


nonEmpty : String -> Maybe String
nonEmpty value =
    if value == "" then
        Nothing

    else
        Just value



-- MISSING DETAILS


{-| Next Actions of current work lacking a detail, whatever the view filters. The reading list
doesn't count. `actionLacks` in `src/domain/missing-details.ts` counts by the same rule for
"What to do next?": change both together.
-}
missingActions : Model -> Detail -> List Action
missingActions model detail =
    model.snapshot.actions
        |> List.map (effectiveAction model)
        |> List.filter
            (\action ->
                action.status == ActionStatus.Next
                    && belongsToActiveProject model action
                    && not (isReading model action)
                    && Detail.isMissing detail action
            )
        |> List.sortWith comparePriority
        |> Data.focusFirst


{-| Where the list opens from the board: the first detail something lacks.
-}
firstMissing : Model -> Detail
firstMissing model =
    Detail.all
        |> List.filter (not << List.isEmpty << missingActions model)
        |> List.head
        |> Maybe.withDefault Detail.Energy


{-| In place of the board: the Actions lacking one detail, each with that detail's choices, so a
handful is filled in with a tap each. A filled-in one leaves the list.
-}
missingView : Model -> Detail -> Html Msg
missingView model detail =
    let
        actions =
            missingActions model detail

        chip option =
            button
                [ classList [ ( "is-active", option == detail ) ]
                , attribute "aria-pressed" (Ui.boolAttribute (option == detail))
                , onClick (ShowMissing (Just option))
                ]
                [ text (Detail.label option ++ " · " ++ String.fromInt (List.length (missingActions model option))) ]
    in
    div [ class "dg-view dg-board-view is-missing-details" ]
        [ div [ class "dg-toolbar dg-one-bar" ]
            [ button [ onClick (ShowMissing Nothing) ] [ text "← Back to my view" ]
            , div [ class "dg-missing-choices", attribute "role" "group", attribute "aria-labelledby" "dg-missing-label" ]
                (span [ id "dg-missing-label", class "dg-missing-label" ] [ text "Missing:" ] :: List.map chip Detail.all)
            ]
        , div [ class "dg-board is-single-column" ]
            [ section [ class "dg-column", attribute "aria-labelledby" "dg-missing-heading" ]
                [ header [ class "dg-column-header" ]
                    [ span [ id "dg-missing-heading" ]
                        [ text (Ui.plural (List.length actions) "Next Action" ++ " without " ++ Detail.without detail) ]
                    ]
                , if List.isEmpty actions then
                    Ui.emptyState Ui.Calm "Nothing left to fill in" ("Every Next Action has " ++ Detail.without detail ++ ".")

                  else
                    div [ class "dg-card-list", attribute "role" "list" ] (List.map (missingItem model detail) actions)
                ]
            ]
        , celebrationView model
        ]


missingItem : Model -> Detail -> Action -> Html Msg
missingItem model detail action =
    let
        labelId =
            "dg-fill-in-" ++ action.id

        choice label command =
            button [ class "dg-fill-in-choice", onClick (Send IgnoreReply command) ] [ text label ]

        options =
            case detail of
                Detail.Energy ->
                    List.map (\energy -> choice (Energy.withSymbol energy) (Command.FillInEnergy action.id energy)) Energy.all

                Detail.Estimate ->
                    List.map (\minutes -> choice (Estimate.withSymbol minutes) (Command.FillInEstimate action.id minutes)) Estimate.all

                Detail.Mode ->
                    -- Modes are free text: the ones used most, and the dialog for any other.
                    List.map (\mode -> choice (Mode.label mode) (Command.FillInMode action.id mode)) (commonModes model)
                        ++ [ choice "Another mode…" (Command.EditActionModal action.id) ]
    in
    article [ classList (cardClasses model action), attribute "role" "listitem" ]
        (cardContent model action
            ++ [ div [ class "dg-fill-in", attribute "role" "group", attribute "aria-labelledby" labelId ]
                    (span [ id labelId, class "dg-sr-only" ] [ text (Detail.label detail ++ " for " ++ action.title) ] :: options)
               ]
        )


commonModes : Model -> List String
commonModes model =
    let
        uses mode =
            model.snapshot.actions |> List.filter (\action -> action.mode == Just mode) |> List.length
    in
    Data.modes model.snapshot.actions
        |> List.sortBy (negate << uses)
        |> List.take 6



-- PINNED


{-| The pinned Action while it is open. A Calendar Action of today is in the strip above the
columns anyway. Finished it leaves, and Undo brings it back.
-}
pinnedAction : Model -> Maybe Action
pinnedAction model =
    model.pinned
        |> Maybe.andThen (\actionId -> Data.findAction actionId model.snapshot.actions)
        |> Maybe.map (effectiveAction model)
        |> Maybe.andThen
            (\action ->
                if ActionStatus.isOpen action.status && not (Agenda.isToday (agendaClock model) action) then
                    Just action

                else
                    Nothing
            )


isPinned : Maybe Action -> Action -> Bool
isPinned pinned action =
    Maybe.map .id pinned == Just action.id


{-| Says that the board shows one context, and leads back to the view it had.
-}
hereView : { a | context : String } -> Html Msg
hereView { context } =
    div [ class "dg-board-here" ]
        [ strong [] (Ui.contextLabel context)
        , button [ class "dg-flat-button dg-quiet-button", onClick LeaveContext ] [ text "Show all" ]
        ]


{-| The Action taken in "What to do next?", whatever the view filters, hides or searches for: its
card moves here from its column until it is finished or dismissed. It keeps the card's id and
keys, but isn't dragged, since it has no place in an order here.
-}
pinnedView : Model -> Maybe Action -> Html Msg
pinnedView model pinned =
    case pinned of
        Nothing ->
            text ""

        Just action ->
            section [ class "dg-pinned", attribute "aria-labelledby" "dg-pinned-label" ]
                [ div [ class "dg-pinned-head" ]
                    [ span [ id "dg-pinned-label", class "dg-today-label" ] [ text "Picked in What to do next?" ]
                    , button [ class "dg-icon-button dg-flat-button dg-pinned-dismiss", onClick Unpin ]
                        (Ui.iconLabel "×" ("Unpin " ++ action.title))
                    ]
                , article
                    [ classList (cardClasses model action)
                    , id (cardDomId action.id)
                    , tabindex 0
                    , Keys.onRowKey (cardDomId action.id) (CardKey action.id)
                    ]
                    (cardContent model action)
                ]



-- TODAY


agendaClock : Model -> Agenda.Clock
agendaClock model =
    case model.now of
        Just now ->
            Agenda.clock model.zone now

        Nothing ->
            { day = model.snapshot.today, minute = Nothing }


{-| Today's Calendar Actions, whatever the view filters, hides or searches for:
what has to happen today is in view whenever the board is.
-}
todayActions : Model -> List Action
todayActions model =
    Agenda.todayActions (agendaClock model) (List.map (effectiveAction model) model.snapshot.actions)


{-| A strip above the columns, one line per Action. From an hour before its start
an Action stands out by its wording ("In 25 min", "Now", "Earlier") and a calm
accent, not a warning colour: it is a reminder, not a problem. It stays marked once
it is over, until it is ticked off or moved.
-}
todayView : Model -> List Action -> Html Msg
todayView model actions =
    if List.isEmpty actions then
        text ""

    else
        section [ class "dg-today", attribute "aria-labelledby" "dg-today-label" ]
            [ span [ id "dg-today-label", class "dg-today-label" ] [ text "Today" ]
            , ul [ class "dg-today-list" ] (List.map (todayItem model) actions)
            ]


{-| When one of today's Actions is, by the clock: a class for its state, and the words.
-}
todayMoment : Model -> Action -> ( String, String )
todayMoment model action =
    case Agenda.moment (agendaClock model) action of
        Agenda.AllDay ->
            ( "", "All day" )

        Agenda.Later from until ->
            ( "", from ++ "–" ++ until )

        Agenda.Soon minutes from until ->
            ( "is-soon", "In " ++ String.fromInt minutes ++ " min · " ++ from ++ "–" ++ until )

        Agenda.Now until ->
            ( "is-now", "Now · until " ++ until )

        Agenda.Earlier from until ->
            ( "is-earlier", "Earlier · " ++ from ++ "–" ++ until )


todayItem : Model -> Action -> Html Msg
todayItem model action =
    let
        ( state, when ) =
            todayMoment model action

        project =
            action.projectId |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects)
    in
    li [ classList [ ( "dg-today-item", True ), ( state, state /= "" ) ] ]
        [ Ui.labelled ("Mark done: " ++ action.title)
            (input [ type_ "checkbox", class "dg-card-done", checked False, onCheck (ToggleDone action.id) ] [])
        , span [ class "dg-today-time" ] [ text when ]
        , span [ class "dg-today-title" ] (titleLinks action)
        , Ui.maybeView project (\owner -> span [ class "dg-today-project" ] [ text owner.title ])

        -- The same menu as a card's: edit, and the moves a card offers.
        , button
            [ class "dg-icon-button dg-flat-button dg-today-menu"
            , Ui.onPointer (\x y -> Send IgnoreReply (actionMenu x y model action))
            ]
            (Ui.iconLabel "•••" ("Actions for " ++ action.title))
        ]


{-| An Action's title with the links written in it clickable.
-}
titleLinks : Action -> List (Html Msg)
titleLinks action =
    Links.view
        { openUrl = \url -> Send IgnoreReply (Command.OpenLink url)
        , openNote = \link -> Send IgnoreReply (Command.OpenNoteLink link action.file.path)
        }
        action.title


cardDomId : ActionId -> String
cardDomId actionId =
    "dg-action-" ++ actionId



-- GROUPING


buildGroups : Model -> List Group
buildGroups model =
    let
        actions =
            model.snapshot.actions
                |> List.map (effectiveAction model)
                |> List.filter
                    (if model.attentionOnly then
                        Data.needsAttention model.snapshot.today

                     else if model.focusOnly then
                        \action -> Data.focusRank action < 2 && matchesAll model action

                     else
                        matchesAll model
                    )
                -- Today's Calendar Actions are shown above the columns instead.
                |> List.filter (not << Agenda.isToday (agendaClock model))
                |> sortActions model

        grouped =
            List.foldl
                (\action buckets ->
                    let
                        key =
                            groupKeyOf model.configuration.groupBy action
                    in
                    Dict.update (groupKeyString key)
                        (\existing ->
                            Just ( key, action :: (Maybe.map Tuple.second existing |> Maybe.withDefault []) )
                        )
                        buckets
                )
                Dict.empty
                actions

        present key =
            Dict.member (groupKeyString key) grouped

        -- Showing what needs attention, no column is hidden and none is empty.
        visible =
            if model.attentionOnly then
                AllColumns

            else
                model.configuration.visibleColumns

        keys =
            case model.configuration.groupBy of
                GroupByStatus ->
                    if model.attentionOnly then
                        ActionStatus.all |> List.map StatusGroup |> List.filter present

                    else
                        statusColumnKeys model |> List.map StatusGroup

                GroupByEnergy ->
                    -- Low, normal (no level), high, rather than alphabetically.
                    [ EnergyGroup (Just Energy.Low), EnergyGroup Nothing, EnergyGroup (Just Energy.High) ]
                        |> List.filter present
                        |> applyVisible visible

                GroupByEstimate ->
                    -- Shortest first, and no estimate last.
                    (List.map (Just >> EstimateGroup) Estimate.all ++ [ EstimateGroup Nothing ])
                        |> List.filter present
                        |> applyVisible visible

                _ ->
                    Dict.values grouped
                        |> List.map Tuple.first
                        |> applyVisible visible
    in
    List.map
        (\key ->
            { key = key
            , actions = Dict.get (groupKeyString key) grouped |> Maybe.map (Tuple.second >> List.reverse) |> Maybe.withDefault []
            }
        )
        keys


{-| The status columns a status-grouped board lays out: the saved choice when the
view has one, and otherwise every status the settings put on the board.
-}
statusColumnKeys : Model -> List ActionStatus
statusColumnKeys model =
    case model.configuration.visibleColumns of
        AllColumns ->
            Settings.statusColumns model.snapshot.settings

        OnlyColumns columns ->
            List.filterMap statusFromKey columns


statusFromKey : String -> Maybe ActionStatus
statusFromKey raw =
    List.filter (\status -> ActionStatus.key status == raw) ActionStatus.all |> List.head


applyVisible : VisibleColumns -> List GroupKey -> List GroupKey
applyVisible visible keys =
    case visible of
        AllColumns ->
            keys

        OnlyColumns allowed ->
            List.filter (\key -> List.member (groupKeyString key) allowed) keys


groupKeyOf : GroupBy -> Action -> GroupKey
groupKeyOf groupBy action =
    case groupBy of
        GroupByStatus ->
            StatusGroup action.status

        GroupByProject ->
            ProjectGroup action.projectId

        GroupByContext ->
            ContextGroup action.context

        GroupByMode ->
            ModeGroup action.mode

        GroupByEnergy ->
            EnergyGroup (Energy.unlessNormal action.energy)

        GroupByEstimate ->
            EstimateGroup action.estimate


{-| The key a column is stored under, in the group buckets and in a saved view.
-}
groupKeyString : GroupKey -> String
groupKeyString key =
    case key of
        StatusGroup status ->
            ActionStatus.key status

        ProjectGroup projectId ->
            Maybe.withDefault "" projectId

        ContextGroup context ->
            Maybe.withDefault "" context

        ModeGroup mode ->
            Maybe.withDefault "" mode

        EnergyGroup energy ->
            Maybe.map Energy.key energy |> Maybe.withDefault ""

        EstimateGroup estimate ->
            Maybe.map Estimate.key estimate |> Maybe.withDefault ""


groupLabel : Model -> GroupKey -> String
groupLabel model key =
    case key of
        StatusGroup status ->
            ActionStatus.label status

        ProjectGroup Nothing ->
            "No project"

        ProjectGroup (Just projectId) ->
            Hierarchy.breadcrumbFor model.snapshot.projects projectId
                |> Maybe.map (withStatusSymbol model projectId)
                |> Maybe.withDefault "Missing project"

        ContextGroup Nothing ->
            "No context"

        ContextGroup (Just context) ->
            capitalized context

        ModeGroup Nothing ->
            "No mode"

        ModeGroup (Just mode) ->
            Mode.label (capitalized mode)

        EnergyGroup Nothing ->
            "Normal energy"

        EnergyGroup (Just energy) ->
            Energy.withSymbol energy

        EstimateGroup Nothing ->
            "No estimate"

        EstimateGroup (Just minutes) ->
            Estimate.withSymbol minutes


{-| Prefixes a Project name with a symbol for its status, so Actions of a Project
that is not Active stand out once the board shows every Project.
-}
withStatusSymbol : Model -> ProjectId -> String -> String
withStatusSymbol model projectId name =
    case Data.findProject projectId model.snapshot.projects |> Maybe.andThen (.status >> statusSymbol) of
        Just symbol ->
            symbol ++ " " ++ name

        Nothing ->
            name


statusSymbol : ProjectStatus -> Maybe String
statusSymbol status =
    case status of
        ProjectStatus.Active ->
            Nothing

        ProjectStatus.Backlog ->
            Just "⏸"

        ProjectStatus.Someday ->
            Just "☁"

        ProjectStatus.Completed ->
            Just "✓"

        ProjectStatus.Cancelled ->
            Just "✕"


capitalized : String -> String
capitalized value =
    String.toUpper (String.left 1 value) ++ String.dropLeft 1 value


columnCandidates : Model -> List GroupKey
columnCandidates model =
    case model.configuration.groupBy of
        GroupByStatus ->
            Settings.statusColumns model.snapshot.settings |> List.map StatusGroup

        _ ->
            let
                config =
                    model.configuration
            in
            buildGroups { model | configuration = { config | visibleColumns = AllColumns } } |> List.map .key



-- FILTERING


matchesAll : Model -> Action -> Bool
matchesAll model action =
    let
        projectText =
            action.projectId
                |> Maybe.andThen (Hierarchy.breadcrumbFor model.snapshot.projects)
                |> Maybe.withDefault ""
    in
    (model.allProjects || belongsToActiveProject model action)
        && Ui.matches model.search [ action.title, projectText ]
        && List.all (matchesFilter model action) model.configuration.filters


{-| The Actions Board is for current project work. An Action without a Project
remains a valid standalone Action; an Action whose referenced Project is missing
is not surfaced as active work.
-}
belongsToActiveProject : Model -> Action -> Bool
belongsToActiveProject model action =
    case action.projectId of
        Nothing ->
            True

        Just projectId ->
            Data.findProject projectId model.snapshot.projects
                |> Maybe.map (\project -> project.status == ProjectStatus.Active)
                |> Maybe.withDefault False


matchesFilter : Model -> Action -> Filter -> Bool
matchesFilter model action filter =
    case filter of
        ByStatus operator values ->
            applyOperator operator (List.member action.status values)

        ByProject operator values ->
            applyOperator operator (List.member action.projectId values || inSubprojectOf model values action)

        ByContext operator values ->
            applyOperator operator (List.member (Maybe.withDefault "" action.context) values)

        ByMode operator values ->
            applyOperator operator (List.member (Maybe.withDefault "" action.mode) values)

        ByEnergy operator values ->
            applyOperator operator (List.member (Energy.unlessNormal action.energy |> Maybe.map Energy.key |> Maybe.withDefault "") values)

        ByEstimate operator values ->
            applyOperator operator (List.member (Maybe.map Estimate.key action.estimate |> Maybe.withDefault "") values)

        ByArea operator values ->
            -- Sub-projects share their top-level Project's area.
            action.projectId
                |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects)
                |> Maybe.andThen (Hierarchy.area model.snapshot.projects)
                |> Maybe.map (\area -> List.member area values)
                |> Maybe.withDefault False
                |> applyOperator operator

        ByDue range ->
            matchesDue model range action.due


{-| A Project filter stands for the Project's whole subtree, so the Actions of
its sub-projects, at any depth, match it too.
-}
inSubprojectOf : Model -> List (Maybe ProjectId) -> Action -> Bool
inSubprojectOf model values action =
    case action.projectId |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects) of
        Just project ->
            values
                |> List.filterMap identity
                |> List.any (\rootId -> Hierarchy.isDescendantOf rootId model.snapshot.projects project)

        Nothing ->
            False


applyOperator : MatchOperator -> Bool -> Bool
applyOperator operator contains =
    case operator of
        Is ->
            contains

        IsNot ->
            not contains


matchesDue : Model -> DueRange -> Maybe String -> Bool
matchesDue model range maybeDue =
    case ( range, maybeDue ) of
        ( DueIsEmpty, Nothing ) ->
            True

        ( DueIsNotEmpty, Just _ ) ->
            True

        ( DueBefore expected, Just due ) ->
            due < expected

        ( DueOnOrBefore expected, Just due ) ->
            due <= expected

        ( DueAfter expected, Just due ) ->
            due > expected

        ( DueOnOrAfter expected, Just due ) ->
            due >= expected

        ( DueWithinDays days, Just due ) ->
            due >= model.snapshot.today && due <= addDays model.snapshot.today days

        _ ->
            False


sortActions : Model -> List Action -> List Action
sortActions model actions =
    let
        key action =
            case model.configuration.sort.field of
                SortByDue ->
                    Maybe.withDefault "9999-99-99" action.due

                SortByTitle ->
                    String.toLower action.title

                SortByProject ->
                    action.projectId
                        |> Maybe.andThen (Hierarchy.breadcrumbFor model.snapshot.projects)
                        |> Maybe.map String.toLower
                        |> Maybe.withDefault "zzzz"

                SortByCreated ->
                    action.created

                SortByManual ->
                    ""

        descending =
            model.configuration.sort.direction == Descending

        -- The drag order is one sort among the others, so choosing another field really re-sorts.
        compareActions left right =
            if model.configuration.sort.field == SortByManual then
                case ( left.priority, right.priority ) of
                    ( Just _, Just _ ) ->
                        if descending then
                            comparePriority right left

                        else
                            comparePriority left right

                    _ ->
                        -- Unranked Actions follow the ranked ones in both directions.
                        case comparePriority left right of
                            EQ ->
                                compare left.id right.id

                            unranked ->
                                unranked

            else if model.configuration.sort.field == SortByDue then
                -- An Action with no due date sorts last in both directions.
                case ( left.due, right.due ) of
                    ( Nothing, Nothing ) ->
                        compare left.id right.id

                    ( Nothing, Just _ ) ->
                        GT

                    ( Just _, Nothing ) ->
                        LT

                    ( Just leftDue, Just rightDue ) ->
                        if descending then
                            compare ( rightDue, right.id ) ( leftDue, left.id )

                        else
                            compare ( leftDue, left.id ) ( rightDue, right.id )

            else if descending then
                compare ( key right, right.id ) ( key left, left.id )

            else
                compare ( key left, left.id ) ( key right, right.id )
    in
    -- Whatever the sort, the Actions in focus come first.
    List.sortWith compareActions actions |> Data.focusFirst


{-| The Manual sort: a ranked Action always comes before an unranked one.
-}
comparePriority : Action -> Action -> Order
comparePriority left right =
    case ( left.priority, right.priority ) of
        ( Just leftPriority, Just rightPriority ) ->
            compare ( leftPriority, left.id ) ( rightPriority, right.id )

        ( Just _, Nothing ) ->
            LT

        ( Nothing, Just _ ) ->
            GT

        ( Nothing, Nothing ) ->
            EQ


{-| The order visible on the board with the dropped card moved. The host keeps
every priority that already fits it, so a drop usually rewrites one Action, and
Actions outside the current filters keep theirs.

Actions in focus are shown ahead of the rest, so the order is ranked only among
the cards on the target's side of that split; the other side's ranks stay as they are.

-}
priorityOrder : Model -> ActionId -> ActionId -> List ActionId
priorityOrder model actionId targetId =
    let
        shown =
            buildGroups model |> List.concatMap .actions

        targetRank =
            shown |> List.filter (\action -> action.id == targetId) |> List.head |> Maybe.map Data.focusRank
    in
    shown
        |> List.filter (\action -> Just (Data.focusRank action) == targetRank || action.id == actionId)
        |> List.map .id
        |> insertBefore actionId targetId


insertBefore : ActionId -> ActionId -> List ActionId -> List ActionId
insertBefore actionId targetId actionIds =
    let
        withoutDragged =
            List.filter ((/=) actionId) actionIds
    in
    List.foldr
        (\candidate result ->
            if candidate == targetId then
                actionId :: candidate :: result

            else
                candidate :: result
        )
        []
        withoutDragged


{-| The options a value filter offers for the field the draft names.
-}
filterValues : Model -> List ( String, String )
filterValues model =
    case model.draft.field of
        FieldStatus ->
            List.map (\status -> ( ActionStatus.key status, ActionStatus.label status )) ActionStatus.all

        FieldProject ->
            ( "", "No project" )
                :: (model.snapshot.projects
                        |> List.map (\project -> ( project.id, Hierarchy.breadcrumb model.snapshot.projects project ))
                        |> List.sortBy Tuple.second
                   )

        FieldContext ->
            Data.contexts model.snapshot.actions |> List.map (\item -> ( item, item ))

        FieldMode ->
            ( "", "No mode" ) :: (Data.modes model.snapshot.actions |> List.map (\item -> ( item, item )))

        FieldEnergy ->
            ( "", "Normal energy" ) :: List.map (\energy -> ( Energy.key energy, Energy.withSymbol energy )) [ Energy.Low, Energy.High ]

        FieldEstimate ->
            List.map (\minutes -> ( Estimate.key minutes, Estimate.withSymbol minutes )) Estimate.all ++ [ ( "", "No estimate" ) ]

        FieldArea ->
            Data.areas model.snapshot.projects |> List.map (\item -> ( item, item ))

        _ ->
            []


{-| The filter the builder would add, or nothing when its value never resolved.
-}
draftFilter : Model -> Maybe Filter
draftFilter model =
    let
        draft =
            model.draft
    in
    case draft.field of
        FieldDue ->
            Just (ByDue (dueRange draft))

        FieldStatus ->
            statusFromKey draft.value |> Maybe.map (\status -> ByStatus draft.operator [ status ])

        FieldProject ->
            Just
                (ByProject draft.operator
                    [ if String.isEmpty draft.value then
                        Nothing

                      else
                        Just draft.value
                    ]
                )

        FieldContext ->
            Just (ByContext draft.operator [ draft.value ])

        FieldMode ->
            Just (ByMode draft.operator [ draft.value ])

        FieldEnergy ->
            Just (ByEnergy draft.operator [ draft.value ])

        FieldEstimate ->
            Just (ByEstimate draft.operator [ draft.value ])

        FieldArea ->
            Just (ByArea draft.operator [ draft.value ])


{-| Adds a filter to the board's. A value filter on a field that already has one with
the same operator widens that one instead: an Action has one context, so "Context is
@Home" and "Context is @Laptop" as two filters, which must all match, would show
nothing, while one "Context is @Home or @Laptop" shows what either allows.
-}
addFilter : Filter -> List Filter -> List Filter
addFilter added filters =
    if List.any (\existing -> widen existing added /= Nothing) filters then
        List.map (\existing -> Maybe.withDefault existing (widen existing added)) filters

    else
        filters ++ [ added ]


widen : Filter -> Filter -> Maybe Filter
widen existing added =
    let
        union current extra =
            current ++ List.filter (\value -> not (List.member value current)) extra
    in
    case ( existing, added ) of
        ( ByStatus operator current, ByStatus other extra ) ->
            if operator == other then
                Just (ByStatus operator (union current extra))

            else
                Nothing

        ( ByProject operator current, ByProject other extra ) ->
            if operator == other then
                Just (ByProject operator (union current extra))

            else
                Nothing

        ( ByContext operator current, ByContext other extra ) ->
            if operator == other then
                Just (ByContext operator (union current extra))

            else
                Nothing

        ( ByMode operator current, ByMode other extra ) ->
            if operator == other then
                Just (ByMode operator (union current extra))

            else
                Nothing

        ( ByEnergy operator current, ByEnergy other extra ) ->
            if operator == other then
                Just (ByEnergy operator (union current extra))

            else
                Nothing

        ( ByEstimate operator current, ByEstimate other extra ) ->
            if operator == other then
                Just (ByEstimate operator (union current extra))

            else
                Nothing

        ( ByArea operator current, ByArea other extra ) ->
            if operator == other then
                Just (ByArea operator (union current extra))

            else
                Nothing

        _ ->
            Nothing


dueRange : FilterDraft -> DueRange
dueRange draft =
    case draft.dueOperator of
        OpBefore ->
            DueBefore draft.dueValue

        OpOnOrBefore ->
            DueOnOrBefore draft.dueValue

        OpAfter ->
            DueAfter draft.dueValue

        OpOnOrAfter ->
            DueOnOrAfter draft.dueValue

        OpWithinNextDays ->
            DueWithinDays (String.toInt draft.dueValue |> Maybe.withDefault 7)

        OpIsEmpty ->
            DueIsEmpty

        OpIsNotEmpty ->
            DueIsNotEmpty


describeFilter : Model -> Filter -> String
describeFilter model filter =
    case filter of
        ByDue range ->
            describeDue range

        ByStatus operator values ->
            described "Status" operator (List.map ActionStatus.label values)

        ByProject operator values ->
            described "Project"
                operator
                (List.map
                    (\maybeId ->
                        case maybeId of
                            Nothing ->
                                "No project"

                            Just projectId ->
                                Hierarchy.breadcrumbFor model.snapshot.projects projectId |> Maybe.withDefault "Missing project"
                    )
                    values
                )

        ByContext operator values ->
            described "Context" operator values

        ByMode operator values ->
            described "Mode"
                operator
                (List.map
                    (\value ->
                        if String.isEmpty value then
                            "No mode"

                        else
                            value
                    )
                    values
                )

        ByEnergy operator values ->
            described "Energy"
                operator
                (List.map (\raw -> Energy.fromKey raw |> Maybe.map Energy.label |> Maybe.withDefault "normal") values)

        ByEstimate operator values ->
            described "Estimate"
                operator
                (List.map (\raw -> Estimate.fromKey raw |> Maybe.map Estimate.label |> Maybe.withDefault "none") values)

        ByArea operator values ->
            described "Area" operator values


described : String -> MatchOperator -> List String -> String
described field operator names =
    field
        ++ (case operator of
                Is ->
                    " is "

                IsNot ->
                    " is not "
           )
        ++ String.join " or " names


describeDue : DueRange -> String
describeDue range =
    case range of
        DueBefore date ->
            "Due before " ++ Date.display date

        DueOnOrBefore date ->
            "Due on or before " ++ Date.display date

        DueAfter date ->
            "Due after " ++ Date.display date

        DueOnOrAfter date ->
            "Due on or after " ++ Date.display date

        DueWithinDays days ->
            "Due within " ++ String.fromInt days ++ " days"

        DueIsEmpty ->
            "Due is empty"

        DueIsNotEmpty ->
            "Due is not empty"



-- MENU


actionMenu : Float -> Float -> Model -> Action -> Command
actionMenu x y model action =
    let
        statusEntries =
            List.map
                (\status -> MenuItem (tick (status == action.status) ++ ActionStatus.label status) (Command.SetActionStatus action.id status))
                ActionStatus.all

        contexts =
            Data.contexts model.snapshot.actions

        contextEntries =
            List.map
                (\context ->
                    MenuItem (tick (action.context == Just context) ++ "📍 " ++ context) (Command.SetActionContext action.id context)
                )
                contexts

        modes =
            Data.modes model.snapshot.actions

        modeEntries =
            List.map
                (\mode ->
                    MenuItem (tick (action.mode == Just mode) ++ Mode.label mode) (Command.SetActionMode action.id mode)
                )
                modes
    in
    Command.ShowMenu x
        y
        (statusEntries
            ++ (if List.isEmpty contexts then
                    []

                else
                    MenuSeparator :: contextEntries
               )
            ++ (if List.isEmpty modes || action.status == ActionStatus.Waiting then
                    []

                else
                    MenuSeparator :: modeEntries
               )
            ++ [ MenuSeparator
               , if action.focus then
                    MenuItem "Take out of focus" (Command.SetActionFocus action.id False)

                 else
                    MenuItem "★ Put in focus" (Command.SetActionFocus action.id True)
               , MenuItem "Edit…" (Command.EditActionModal action.id)
               , MenuItem "Delegate by email…" (Command.DelegateActionByEmail action.id)
               , -- The host leaves it out where no agent can be handed anything, and says "See the agent's progress…" for one at work.
                 MenuItem "Delegate to agent…" (Command.DelegateActionToAgent action.id)
               , MenuItem "Move back to Inbox" (Command.MoveActionToInbox action.id)
               , MenuItem "Delete Action…" (Command.TrashAction action.id)
               ]
        )


tick : Bool -> String
tick marked =
    if marked then
        "✓ "

    else
        ""



-- KEYS FOR SELECT CONTROLS


groupByKey : GroupBy -> String
groupByKey groupBy =
    case groupBy of
        GroupByStatus ->
            "status"

        GroupByProject ->
            "project"

        GroupByContext ->
            "context"

        GroupByMode ->
            "mode"

        GroupByEnergy ->
            "energy"

        GroupByEstimate ->
            "estimate"


sortFieldKey : SortField -> String
sortFieldKey field =
    case field of
        SortByManual ->
            "manual"

        SortByCreated ->
            "created"

        SortByDue ->
            "due"

        SortByTitle ->
            "title"

        SortByProject ->
            "project"


operatorKey : MatchOperator -> String
operatorKey operator =
    case operator of
        Is ->
            "in"

        IsNot ->
            "notIn"


filterFieldKey : FilterField -> String
filterFieldKey field =
    case field of
        FieldStatus ->
            "status"

        FieldProject ->
            "project"

        FieldContext ->
            "context"

        FieldMode ->
            "mode"

        FieldEnergy ->
            "energy"

        FieldEstimate ->
            "estimate"

        FieldArea ->
            "area"

        FieldDue ->
            "due"


dueOperatorKey : DueOperator -> String
dueOperatorKey operator =
    case operator of
        OpBefore ->
            "before"

        OpOnOrBefore ->
            "onOrBefore"

        OpAfter ->
            "after"

        OpOnOrAfter ->
            "onOrAfter"

        OpWithinNextDays ->
            "withinNextDays"

        OpIsEmpty ->
            "isEmpty"

        OpIsNotEmpty ->
            "isNotEmpty"



-- HELPERS


removeAt : Int -> List a -> List a
removeAt index values =
    List.indexedMap Tuple.pair values |> List.filter (\( candidate, _ ) -> candidate /= index) |> List.map Tuple.second


{-| Calendar arithmetic on `yyyy-mm-dd`, through the day number of the proleptic
Gregorian calendar.
-}
addDays : String -> Int -> String
addDays date amount =
    case String.split "-" date |> List.filterMap String.toInt of
        [ year, month, day ] ->
            dateFromOrdinal (ordinal year month day + amount)

        _ ->
            date


ordinal : Int -> Int -> Int -> Int
ordinal year month day =
    let
        adjustedYear =
            if month <= 2 then
                year - 1

            else
                year

        adjustedMonth =
            if month <= 2 then
                month + 12

            else
                month
    in
    365 * adjustedYear + adjustedYear // 4 - adjustedYear // 100 + adjustedYear // 400 + (153 * (adjustedMonth - 3) + 2) // 5 + day - 1


dateFromOrdinal : Int -> String
dateFromOrdinal value =
    let
        era =
            value // 146097

        dayOfEra =
            value - era * 146097

        yearOfEra =
            (dayOfEra - dayOfEra // 1460 + dayOfEra // 36524 - dayOfEra // 146096) // 365

        rawYear =
            yearOfEra + era * 400

        dayOfYear =
            dayOfEra - (365 * yearOfEra + yearOfEra // 4 - yearOfEra // 100)

        monthPrime =
            (5 * dayOfYear + 2) // 153

        day =
            dayOfYear - (153 * monthPrime + 2) // 5 + 1

        month =
            monthPrime
                + (if monthPrime < 10 then
                    3

                   else
                    -9
                  )

        year =
            rawYear
                + (if month <= 2 then
                    1

                   else
                    0
                  )

        pad number =
            String.padLeft 2 '0' (String.fromInt number)
    in
    String.fromInt year ++ "-" ++ pad month ++ "-" ++ pad day



-- DECODING


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "snapshot" ->
                        Decode.map SnapshotEvent (Decode.field "snapshot" Data.snapshotDecoder)

                    "progress" ->
                        Decode.map ProgressEvent (Decode.field "progress" progressDecoder)

                    "images" ->
                        Decode.map ImagesEvent imagesDecoder

                    "celebrate" ->
                        Decode.map CelebrateEvent (Decode.field "celebration" celebrationDecoder)

                    "pin-action" ->
                        Decode.map PinActionEvent (Decode.field "actionId" Decode.string)

                    "focus-list" ->
                        Decode.succeed FocusListEvent

                    "show-missing" ->
                        Decode.map ShowMissingEvent (Decode.field "detail" Detail.decoder)

                    "show-context" ->
                        Decode.map ShowContextEvent (Decode.field "context" Decode.string)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )


imagesDecoder : Decoder (Dict ProjectId String)
imagesDecoder =
    Decode.field "images" (Decode.dict Decode.string)


progressDecoder : Decoder Progress
progressDecoder =
    Decode.map4 Progress
        (Decode.field "today" Days.dayDecoder)
        (Decode.field "days" (Decode.list Days.dayDecoder))
        (Decode.field "streak"
            (Decode.map2 (\days left -> { days = days, restDaysLeft = left })
                (Decode.field "days" Decode.int)
                (Decode.field "restDaysLeft" Decode.int)
            )
        )
        (Decode.field "doneToday"
            (Decode.list
                (Decode.map4 FinishedToday
                    (Decode.field "id" Decode.string)
                    (Decode.field "title" Decode.string)
                    (Decode.field "path" Decode.string)
                    (Decode.field "context" (Decode.nullable Decode.string))
                )
            )
        )


celebrationDecoder : Decoder Celebration
celebrationDecoder =
    Decode.map5 Celebration
        (Decode.field "headline" Decode.string)
        (Decode.field "big" Decode.bool)
        (Decode.maybe (Decode.field "note" Decode.string))
        (Decode.maybe (Decode.field "memory" Decode.string))
        (Decode.maybe (Decode.field "image" Decode.string))
