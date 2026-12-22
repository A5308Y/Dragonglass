port module Inbox exposing (main)

import Browser
import Browser.Dom
import Dict exposing (Dict)
import Gtd.ActionStatus as ActionStatus exposing (ActionStatus)
import Gtd.Command as Base exposing (ScheduleInput(..))
import Gtd.Command.Inbox as Command exposing (Command, Disposition(..))
import Gtd.Data as Data exposing (InboxItem, Project, Snapshot)
import Gtd.Energy as Energy exposing (Energy)
import Gtd.Estimate as Estimate
import Gtd.Hierarchy as Hierarchy
import Gtd.Id exposing (InboxItemId, ProjectId)
import Gtd.ProjectStatus as ProjectStatus
import Gtd.Ui as Ui
import Kit.Date as Date
import Kit.Host as Host exposing (Requests)
import Kit.Picker as Picker exposing (Picker)
import Kit.Ui as Ui exposing (Key(..))
import Html exposing (Html, article, audio, button, div, h2, h3, h4, header, img, input, label, li, node, option, p, section, select, small, span, strong, text, textarea, ul)
import Html.Attributes exposing (alt, attribute, checked, class, classList, controls, for, id, placeholder, preload, selected, src, style, tabindex, title, type_, value)
import Html.Events exposing (onCheck, onClick, onInput)
import Html.Keyed
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Set exposing (Set)
import Task
import Time


port inboxToHost : Encode.Value -> Cmd msg


port inboxFromHost : (Decode.Value -> msg) -> Sub msg


{-| The decision budget for one Inbox Item.
-}
decisionSeconds : Int
decisionSeconds =
    120


{-| What a host reply should finish, and for which Item.
-}
type Pending
    = IgnoreReply
    | LoadBody InboxItemId
    | LoadPreview InboxItemId
    | Working InboxItemId
      -- Several Items deleted at once from the list.
    | TrashMany (List InboxItemId)
    | LoadOutcome ProjectId
      -- The partner's advice on an Item, for the partner switched on with that generation.
    | PartnerReply InboxItemId Int
      -- A recording's transcript.
    | Transcribe InboxItemId


type alias ScheduleFields =
    { allDay : Bool, start : String, duration : String }


{-| A recording's transcript, made on request while processing. It is only shown: kept
here until the view closes, never written to the vault.
-}
type Transcript
    = Transcribing
    | Transcribed String
    | TranscribeFailed String


{-| The processing partner, switched on for one Item (see `src/domain/processing-partner.ts`).
It asks when switched on and on "Check again", never by itself.
-}
type alias Partner =
    { itemId : InboxItemId
    , generation : Int
    , asking : Bool
    , advice : Maybe Advice
    , problem : Maybe String

    -- The Action as it read when last asked: the judgement is of that text.
    , askedAction : String
    }


type alias Advice =
    { actionable : String
    , nonActionable : Maybe String
    , summary : String
    , suggestions : List Suggestion
    , check : Maybe Check
    }


type alias Suggestion =
    { action : String
    , project : Maybe String
    , newProject : Bool
    , desiredOutcome : Maybe String
    , context : Maybe String
    , mode : Maybe String
    , why : String
    }


{-| The partner's judgement of the Action in the form.
-}
type alias Check =
    { verdict : String, note : String, better : Maybe String }


type alias Model =
    { snapshot : Snapshot

    -- Active Projects with an issue: Inbox zero waits until there are none.
    , projectIssues : Int

    -- Shortcuts are shown with ⌘ on Apple devices and Ctrl elsewhere.
    , mac : Bool
    , hostSnapshot : Snapshot
    , setAside : Dict InboxItemId String
    , search : String
    , processing : Bool
    , cursor : Int
    , requested : Maybe InboxItemId
    , sessionTotal : Int
    , seconds : Int
    , body : Maybe LoadedBody
    , selected : Maybe InboxItemId

    -- Rows picked with ⌘-click, Shift-click or Space, to delete together.
    , checked : Set InboxItemId

    -- Where a Shift-click range starts: the last row clicked or moved to. Not the
    -- selection, which focus moves to the clicked row before the click arrives.
    , anchor : Maybe InboxItemId
    , preview : Maybe LoadedBody
    , previewRequested : Maybe InboxItemId
    , project : Picker Project
    , context : Picker String
    , mode : Picker String
    , desiredOutcome : String

    -- The vision last loaded from the chosen Project, to tell it from text typed here.
    , loadedOutcome : Maybe { projectId : ProjectId, text : String }
    , nextAction : String
    , actionStatus : ActionStatus
    , waitingSince : String
    , followUp : String
    , energy : Maybe Energy
    , estimate : Maybe Int
    , schedule : ScheduleFields
    , someday : Bool
    , backlog : Bool
    , fileOriginal : Bool

    -- The form's mode, energy and estimate are unfolded.
    , moreOpen : Bool
    , requests : Requests Pending
    , error : Maybe String

    -- The processing partner: whether it can be asked here, and the one for the current Item.
    , partnerAvailable : Bool
    , partner : Maybe Partner
    , partnerGeneration : Int

    -- Recordings can be transcribed on this device; the transcripts made so far.
    , transcribeAvailable : Bool
    , transcripts : Dict InboxItemId Transcript

    -- The tab was closed: timers off (see `Host.isClosing`).
    , closed : Bool
    }


type Msg
    = GotHost Decode.Value
    | Tick Time.Posix
    | SearchChanged String
    | StartProcessing (Maybe InboxItemId)
    | ShowList
    | ProjectPicker (Picker.PickerMsg Project)
    | StartSubProject Project
    | ContextPicker (Picker.PickerMsg String)
    | ModePicker (Picker.PickerMsg String)
    | DesiredOutcomeChanged String
    | NextActionChanged String
    | UseTitleAsAction
    | UseTitleAsProject
    | ActionStatusChanged ActionStatus
    | WaitingSinceChanged String
    | FollowUpChanged String
    | ShowMore
    | EnergyChanged (Maybe Energy)
    | EstimateChanged (Maybe Int)
    | SetAllDay Bool
    | ScheduledStartChanged String
    | ScheduledDurationChanged String
    | SetSomeday Bool
    | SetBacklog Bool
    | SetFileOriginal Bool
    | DeleteItem InboxItemId
    | ReviewPullRequest InboxItemId
    | ReadNewsletter InboxItemId
    | ProcessItem
    | RowKey InboxItemId Key
    | SelectRow InboxItemId
    | ClickRow InboxItemId ClickKind
    | ToggleChecked InboxItemId
    | ClearChecked
    | DeleteChecked
    | ProcessorChord Chord
    | Focused
    | StartPartner
    | AskPartnerAgain
    | StopPartner
    | UseSuggestion Suggestion
    | UseBetterAction String
    | TranscribeItem InboxItemId
    | Send Pending Command


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init >> withPreview
        , update = \msg model -> update msg model |> withPreview
        , subscriptions = subscriptions
        , view = view
        }


type alias Flags =
    { snapshot : Snapshot, initialProcessing : Bool, projectIssues : Int, mac : Bool, partner : Bool, transcribe : Bool }


init : Decode.Value -> ( Model, Cmd Msg )
init flagsValue =
    case Decode.decodeValue flagsDecoder flagsValue of
        Ok flags ->
            let
                model =
                    initialModel flags.snapshot
                        |> (\initial -> { initial
                                | projectIssues = flags.projectIssues
                                , mac = flags.mac
                                , partnerAvailable = flags.partner
                                , transcribeAvailable = flags.transcribe
                               }
                           )
            in
            if flags.initialProcessing && not (List.isEmpty flags.snapshot.inboxItems) then
                enterProcessing Nothing model

            else
                ( model, Cmd.none )

        Err error ->
            ( { blank | error = Just (Decode.errorToString error) }, Cmd.none )


initialModel : Snapshot -> Model
initialModel snapshot =
    { snapshot = snapshot
    , hostSnapshot = snapshot
    , projectIssues = 0
    , mac = False
    , setAside = Dict.empty
    , search = ""
    , processing = False
    , cursor = 0
    , requested = Nothing
    , sessionTotal = 0
    , seconds = decisionSeconds
    , body = Nothing
    , selected = Nothing
    , checked = Set.empty
    , anchor = Nothing
    , preview = Nothing
    , previewRequested = Nothing
    , project = Picker.init "" Nothing
    , context = Picker.init "" Nothing
    , mode = Picker.init "" Nothing
    , desiredOutcome = ""
    , loadedOutcome = Nothing
    , nextAction = ""
    , actionStatus = ActionStatus.Next
    , waitingSince = snapshot.today
    , followUp = ""
    , energy = Nothing
    , estimate = Nothing
    , schedule = { allDay = False, start = "", duration = String.fromInt snapshot.settings.defaultDurationMinutes }
    , someday = False
    , backlog = False
    , fileOriginal = False
    , moreOpen = False
    , requests = Host.noRequests
    , error = Nothing
    , partnerAvailable = False
    , partner = Nothing
    , partnerGeneration = 0
    , transcribeAvailable = False
    , transcripts = Dict.empty
    , closed = False
    }


blank : Model
blank =
    initialModel Data.empty


subscriptions : Model -> Sub Msg
subscriptions model =
    if model.closed then
        Sub.none

    else
        subscriptionsWhileOpen model


subscriptionsWhileOpen : Model -> Sub Msg
subscriptionsWhileOpen model =
    Sub.batch
        [ inboxFromHost GotHost
        , if model.processing then
            Time.every 1000 Tick

          else
            Sub.none
        ]


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            if Host.isClosing value then
                ( { model | closed = True }, Cmd.none )

            else
                receiveHost value model

        Tick _ ->
            ( { model | seconds = max 0 (model.seconds - 1) }, Cmd.none )

        SearchChanged search ->
            -- Picked rows are let go, so a delete never takes Items the search hides.
            ( { model | search = search, checked = Set.empty }, Cmd.none )

        StartProcessing maybeId ->
            enterProcessing maybeId model

        ShowList ->
            ( withoutPartner { model | processing = False }, Cmd.none )

        ProjectPicker pickerMsg ->
            let
                picked =
                    pickProject pickerMsg model

                chosen =
                    Picker.selection picked |> Maybe.map .id

                -- A vision loaded from the Project before goes with it, unless it was edited here.
                untouched =
                    String.isEmpty (String.trim model.desiredOutcome)
                        || Maybe.map .text model.loadedOutcome == Just model.desiredOutcome

                next =
                    if untouched then
                        { model | project = picked, desiredOutcome = "", loadedOutcome = Nothing }

                    else
                        { model | project = picked }
            in
            if chosen == (Picker.selection model.project |> Maybe.map .id) then
                ( { model | project = picked }, Cmd.none )

            else
                case chosen of
                    Just projectId ->
                        send (LoadOutcome projectId) (Command.ReadDesiredOutcome projectId) next

                    Nothing ->
                        ( next, Cmd.none )

        StartSubProject parent ->
            let
                ( next, cmd ) =
                    update (ProjectPicker (Picker.Typed (Hierarchy.breadcrumb model.snapshot.projects parent ++ Hierarchy.separator))) model
            in
            ( next, Cmd.batch [ cmd, focus projectInputId ] )

        ContextPicker pickerMsg ->
            ( { model | context = Picker.update pickerMsg (contextSuggestions model) identity model.context }, Cmd.none )

        ModePicker pickerMsg ->
            ( { model | mode = Picker.update pickerMsg (modeSuggestions model) identity model.mode }, Cmd.none )

        DesiredOutcomeChanged desiredOutcome ->
            ( { model | desiredOutcome = desiredOutcome }, Cmd.none )

        NextActionChanged nextAction ->
            ( { model | nextAction = nextAction }, Cmd.none )

        UseTitleAsAction ->
            case currentItem model of
                Just item ->
                    ( { model | nextAction = titlePrefill item }, focus nextActionId )

                Nothing ->
                    ( model, Cmd.none )

        UseTitleAsProject ->
            case currentItem model of
                Just item ->
                    ( { model | project = Picker.init (titlePrefill item) Nothing }, focus projectInputId )

                Nothing ->
                    ( model, Cmd.none )

        ActionStatusChanged actionStatus ->
            ( { model | actionStatus = actionStatus }, Cmd.none )

        WaitingSinceChanged waitingSince ->
            ( { model | waitingSince = waitingSince }, Cmd.none )

        FollowUpChanged followUp ->
            ( { model | followUp = followUp }, Cmd.none )

        ShowMore ->
            ( { model | moreOpen = True }, Cmd.none )

        EnergyChanged energy ->
            ( { model | energy = energy }, Cmd.none )

        EstimateChanged estimate ->
            ( { model | estimate = estimate }, Cmd.none )

        SetAllDay allDay ->
            let
                schedule =
                    model.schedule
            in
            ( { model
                | schedule =
                    { schedule
                        | allDay = allDay
                        , start =
                            if allDay then
                                String.left 10 schedule.start

                            else if String.isEmpty schedule.start then
                                ""

                            else
                                String.left 10 schedule.start ++ "T09:00"
                    }
              }
            , Cmd.none
            )

        ScheduledStartChanged start ->
            let
                schedule =
                    model.schedule
            in
            ( { model | schedule = { schedule | start = start } }, Cmd.none )

        ScheduledDurationChanged duration ->
            let
                schedule =
                    model.schedule
            in
            ( { model | schedule = { schedule | duration = duration } }, Cmd.none )


        -- Someday/Maybe and Backlog both park the Project instead of activating it, so
        -- at most one of them is on.
        SetSomeday someday ->
            ( { model | someday = someday, backlog = model.backlog && not someday }, Cmd.none )

        SetBacklog backlog ->
            ( { model | backlog = backlog, someday = model.someday && not backlog }, Cmd.none )

        SetFileOriginal fileOriginal ->
            ( { model | fileOriginal = fileOriginal }, Cmd.none )

        ReviewPullRequest itemId ->
            sendForItem itemId (Command.ReviewPullRequest itemId) model

        ReadNewsletter itemId ->
            sendForItem itemId (Command.ReadNewsletter itemId) model

        DeleteItem itemId ->
            let
                ( next, cmd ) =
                    sendForItem itemId (Command.TrashInboxItem itemId) model
            in
            -- In the list, focus stays on the row that takes the deleted one's place.
            if model.processing then
                ( next, cmd )

            else
                selectRow (neighbourRow itemId model) next |> Tuple.mapSecond (\focusCmd -> Cmd.batch [ cmd, focusCmd ])

        SelectRow itemId ->
            ( { model | selected = Just itemId }, Cmd.none )

        ClickRow itemId kind ->
            ( clickRow itemId kind model, Cmd.none )

        ToggleChecked itemId ->
            ( { model | checked = toggleInSet itemId model.checked, selected = Just itemId, anchor = Just itemId }, Cmd.none )

        ClearChecked ->
            -- The bar goes with its button, so the focus moves back to the list.
            ( { model | checked = Set.empty }, focusRow (selectedItem model |> Maybe.map .id) )

        DeleteChecked ->
            deleteChecked model

        RowKey focusedId key ->
            let
                -- The keys act on the selected Item, the one both markers show, even
                -- if focus has not caught up with the selection yet.
                itemId =
                    selectedItem model |> Maybe.map .id |> Maybe.withDefault focusedId
            in
            case key of
                ArrowDown ->
                    selectRow (adjacentRow 1 itemId model) model

                ArrowUp ->
                    selectRow (adjacentRow -1 itemId model) model

                Enter ->
                    enterProcessing (Just itemId) model

                Character "o" ->
                    case List.filter (\item -> item.id == itemId) model.snapshot.inboxItems of
                        item :: _ ->
                            send IgnoreReply (Command.OpenFile item.file.path) model

                        [] ->
                            ( model, Cmd.none )

                Character "x" ->
                    deleteFromRow itemId model

                Delete ->
                    deleteFromRow itemId model

                Backspace ->
                    deleteFromRow itemId model

                Character " " ->
                    update (ToggleChecked itemId) model

                Escape ->
                    if Set.isEmpty model.checked then
                        ( model, Cmd.none )

                    else
                        ( { model | checked = Set.empty }, Cmd.none )

                _ ->
                    ( model, Cmd.none )

        ProcessorChord chord ->
            case ( chord, currentItem model ) of
                ( ProcessChord, _ ) ->
                    update ProcessItem model

                ( DeleteChord, Just item ) ->
                    update (DeleteItem item.id) model

                ( DeleteChord, Nothing ) ->
                    ( model, Cmd.none )

        Focused ->
            ( model, Cmd.none )

        ProcessItem ->
            case currentItem model of
                Nothing ->
                    ( model, Cmd.none )

                Just item ->
                    let
                        decision =
                            disposition model
                    in
                    if not (List.isEmpty decision.missing) then
                        ( model, Cmd.none )

                    else if Set.member item.id (busyItems model) then
                        ( model, Cmd.none )

                    else
                        processAndMoveOn item.id (Command.ProcessInbox item.id decision.operation (processingInput model)) model

        StartPartner ->
            case currentItem model of
                Just item ->
                    askPartner item
                        { model
                            | partner = Just { itemId = item.id, generation = model.partnerGeneration, asking = False, advice = Nothing, problem = Nothing, askedAction = "" }
                        }

                Nothing ->
                    ( model, Cmd.none )

        AskPartnerAgain ->
            case ( currentItem model, model.partner ) of
                ( Just item, Just partner ) ->
                    if partner.itemId == item.id && not partner.asking then
                        askPartner item model

                    else
                        ( model, Cmd.none )

                _ ->
                    ( model, Cmd.none )

        StopPartner ->
            ( withoutPartner model, Cmd.none )

        UseSuggestion suggestion ->
            useSuggestion suggestion model

        UseBetterAction action ->
            ( { model | nextAction = action }, focus nextActionId )

        TranscribeItem itemId ->
            case Dict.get itemId model.transcripts of
                Just Transcribing ->
                    ( model, Cmd.none )

                _ ->
                    send (Transcribe itemId)
                        (Command.TranscribeInboxItem itemId)
                        { model | transcripts = Dict.insert itemId Transcribing model.transcripts }

        Send pending command ->
            send pending command model


{-| Switches the partner off; a reply still on its way is then ignored.
-}
withoutPartner : Model -> Model
withoutPartner model =
    { model | partner = Nothing, partnerGeneration = model.partnerGeneration + 1 }


{-| Applies a reply to the partner it was asked by; one switched off or moved on since gets nothing.
-}
updatePartner : InboxItemId -> Int -> (Partner -> Partner) -> Model -> Model
updatePartner itemId generation change model =
    case model.partner of
        Just partner ->
            if partner.itemId == itemId && partner.generation == generation then
                { model | partner = Just (change partner) }

            else
                model

        Nothing ->
            model


{-| Sends the partner what the processor shows of the Item, and nothing else.
-}
askPartner : InboxItem -> Model -> ( Model, Cmd Msg )
askPartner item model =
    case model.partner of
        Just partner ->
            send (PartnerReply item.id partner.generation)
                (Command.SuggestProcessing (partnerRequest item model))
                { model | partner = Just { partner | asking = True, problem = Nothing, askedAction = model.nextAction } }

        Nothing ->
            ( model, Cmd.none )


partnerRequest : InboxItem -> Model -> Encode.Value
partnerRequest item model =
    let
        -- A recording's text is its transcript, once there is one; the host's text only names the file.
        body =
            if isAudio item.file.extension then
                case Dict.get item.id model.transcripts of
                    Just (Transcribed transcript) ->
                        transcript

                    _ ->
                        ""

            else
                case model.body of
                    Just loaded ->
                        if loaded.itemId == item.id then
                            loaded.text

                        else
                            ""

                    Nothing ->
                        ""

        kind =
            if isAudio item.file.extension then
                "audio"

            else if item.messageId /= Nothing then
                "mail"

            else
                "note"

        ( project, projectIsNew ) =
            case selectedProject model of
                Just chosen ->
                    ( Hierarchy.breadcrumb model.snapshot.projects chosen, False )

                Nothing ->
                    ( Picker.query model.project, not (String.isEmpty (Picker.query model.project)) )

        -- The Projects the picker finds, without the finished ones nobody files into.
        projects =
            model.snapshot.projects
                |> List.filter (\candidate -> not (List.member (ProjectStatus.key candidate.status) [ "completed", "cancelled" ]))
                |> List.map (\candidate -> ( Hierarchy.breadcrumb model.snapshot.projects candidate, ProjectStatus.key candidate.status ))
                |> List.sortBy Tuple.first
    in
    Encode.object
        [ ( "item"
          , Encode.object
                [ ( "title", Encode.string item.title )
                , ( "body", Encode.string body )
                , ( "kind", Encode.string kind )
                ]
          )
        , ( "form"
          , Encode.object
                [ ( "project", Encode.string project )
                , ( "projectIsNew", Encode.bool projectIsNew )
                , ( "vision", Encode.string model.desiredOutcome )
                , ( "action", Encode.string model.nextAction )
                , ( "status", Encode.string (ActionStatus.key model.actionStatus) )
                , ( "context", Encode.string (Picker.query model.context) )
                , ( "mode", Encode.string (Picker.query model.mode) )
                ]
          )
        , ( "projects"
          , Encode.list
                (\( name, status ) -> Encode.object [ ( "name", Encode.string name ), ( "status", Encode.string status ) ])
                projects
          )
        , ( "contexts", Encode.list Encode.string (Data.contexts model.snapshot.actions) )
        , ( "modes", Encode.list Encode.string (Data.modes model.snapshot.actions) )
        ]


{-| Fills the form with a suggestion: the Action, its Project (an existing one is
chosen as in the picker, so its vision loads), its context and its mode. Without a Project the
field is emptied, or a name typed there would become one.
-}
useSuggestion : Suggestion -> Model -> ( Model, Cmd Msg )
useSuggestion suggestion model =
    let
        existing =
            if suggestion.newProject then
                Nothing

            else
                suggestion.project
                    |> Maybe.andThen
                        (\name ->
                            List.filter (\project -> Hierarchy.breadcrumb model.snapshot.projects project == name) model.snapshot.projects
                                |> List.head
                        )

        filled =
            { model
                | nextAction = suggestion.action
                , context =
                    case suggestion.context of
                        Just context ->
                            Picker.choose context context model.context

                        Nothing ->
                            model.context
                , mode =
                    case suggestion.mode of
                        Just mode ->
                            Picker.choose mode mode model.mode

                        Nothing ->
                            model.mode

                -- What it filled in is shown.
                , moreOpen = model.moreOpen || suggestion.mode /= Nothing
            }

        ( withProject, cmd ) =
            case ( existing, suggestion.project ) of
                ( Just project, _ ) ->
                    update (ProjectPicker (Picker.Chose project)) filled

                ( Nothing, Just name ) ->
                    ( { filled
                        | project = Picker.init name Nothing
                        , desiredOutcome =
                            if String.isEmpty (String.trim filled.desiredOutcome) || Maybe.map .text filled.loadedOutcome == Just filled.desiredOutcome then
                                Maybe.withDefault "" suggestion.desiredOutcome

                            else
                                filled.desiredOutcome
                        , loadedOutcome = Nothing
                      }
                    , Cmd.none
                    )

                ( Nothing, Nothing ) ->
                    ( { filled
                        | project = Picker.init "" Nothing
                        , desiredOutcome =
                            if Maybe.map .text filled.loadedOutcome == Just filled.desiredOutcome then
                                ""

                            else
                                filled.desiredOutcome
                        , loadedOutcome = Nothing
                      }
                    , Cmd.none
                    )
    in
    ( withProject, Cmd.batch [ cmd, focus nextActionId ] )


{-| Moves the selection and focus together, so the row that shows as selected is
the one the keys act on.
-}
selectRow : Maybe InboxItemId -> Model -> ( Model, Cmd Msg )
selectRow maybeId model =
    case maybeId of
        Just itemId ->
            ( { model | selected = Just itemId, anchor = Just itemId }, focusRow (Just itemId) )

        Nothing ->
            ( model, Cmd.none )


{-| How a row was clicked: as in a mail client, ⌘-click (Ctrl elsewhere) adds or
removes one row and Shift-click picks every row from the last one clicked to this one.
-}
type ClickKind
    = PlainClick
    | ToggleClick
    | RangeClick


clickKindDecoder : Bool -> Decoder ClickKind
clickKindDecoder mac =
    Decode.map3
        (\meta ctrl shift ->
            if shift then
                RangeClick

            else if (mac && meta) || (not mac && ctrl) then
                ToggleClick

            else
                PlainClick
        )
        (Decode.field "metaKey" Decode.bool)
        (Decode.field "ctrlKey" Decode.bool)
        (Decode.field "shiftKey" Decode.bool)


clickRow : InboxItemId -> ClickKind -> Model -> Model
clickRow itemId kind model =
    let
        anchor =
            case model.anchor of
                Just anchorId ->
                    if List.any (\item -> item.id == anchorId) (listedItems model) then
                        Just anchorId

                    else
                        List.head (listedItems model) |> Maybe.map .id

                Nothing ->
                    List.head (listedItems model) |> Maybe.map .id

        clicked =
            { model | selected = Just itemId }
    in
    case kind of
        PlainClick ->
            { clicked | checked = Set.empty, anchor = Just itemId }

        ToggleClick ->
            let
                -- The first ⌘-click keeps the row already selected, so two clicks pick two rows.
                base =
                    case ( Set.isEmpty model.checked, anchor ) of
                        ( True, Just anchorId ) ->
                            if anchorId == itemId then
                                Set.empty

                            else
                                Set.singleton anchorId

                        _ ->
                            model.checked
            in
            { clicked | checked = toggleInSet itemId base, anchor = Just itemId }

        RangeClick ->
            let
                ids =
                    List.map .id (listedItems model)

                range =
                    case ( Maybe.andThen (\anchorId -> indexOfId anchorId ids) anchor, indexOfId itemId ids ) of
                        ( Just from, Just to ) ->
                            ids |> List.drop (min from to) |> List.take (abs (to - from) + 1)

                        _ ->
                            [ itemId ]
            in
            -- The anchor stays put, as in a mail client.
            { clicked | checked = Set.union model.checked (Set.fromList range) }


toggleInSet : comparable -> Set comparable -> Set comparable
toggleInSet value set =
    if Set.member value set then
        Set.remove value set

    else
        Set.insert value set


{-| ⌫ on a row deletes every picked row when there are any, otherwise the row itself.
-}
deleteFromRow : InboxItemId -> Model -> ( Model, Cmd Msg )
deleteFromRow itemId model =
    if Set.isEmpty model.checked then
        update (DeleteItem itemId) model

    else
        deleteChecked model


{-| Deletes the picked rows with one command, so one Undo brings them all back. They
leave the list at once and come back if the delete fails.
-}
deleteChecked : Model -> ( Model, Cmd Msg )
deleteChecked model =
    let
        busy =
            busyItems model

        items =
            List.filter (\item -> Set.member item.id model.checked && not (Set.member item.id busy)) model.hostSnapshot.inboxItems

        ids =
            List.map .id items

        listed =
            List.map .id (listedItems model)

        -- The first row after the last picked one takes the focus, or else the last before it.
        lastIndex =
            listed |> List.indexedMap Tuple.pair |> List.filter (\( _, id ) -> List.member id ids) |> List.map Tuple.first |> List.maximum |> Maybe.withDefault -1

        remaining =
            List.indexedMap Tuple.pair listed |> List.filter (\( _, id ) -> not (List.member id ids))

        neighbour =
            case List.filter (\( index, _ ) -> index > lastIndex) remaining of
                ( _, id ) :: _ ->
                    Just id

                [] ->
                    remaining |> List.reverse |> List.head |> Maybe.map Tuple.second
    in
    if List.isEmpty ids then
        ( model, Cmd.none )

    else
        let
            ( sent, sendCmd ) =
                send (TrashMany ids) (Command.TrashInboxItems ids) model

            setAside =
                List.foldl (\item -> Dict.insert item.id item.file.path) sent.setAside items

            moved =
                { sent
                    | setAside = setAside
                    , snapshot = withoutSetAside setAside sent.hostSnapshot
                    , checked = Set.empty
                }
        in
        selectRow neighbour moved |> Tuple.mapSecond (\focusCmd -> Cmd.batch [ sendCmd, focusCmd ])


enterProcessing : Maybe InboxItemId -> Model -> ( Model, Cmd Msg )
enterProcessing maybeId model =
    let
        items =
            sortedItems model.snapshot.inboxItems

        found =
            maybeId |> Maybe.andThen (\wanted -> indexOf wanted items)
    in
    resetCurrent
        { model
            | processing = True
            , cursor = Maybe.withDefault 0 found
            , requested =
                -- A named Item written a moment ago may not be indexed yet, so the
                -- request outlives this snapshot rather than silently landing on another Item.
                if found == Nothing then
                    maybeId

                else
                    Nothing
            , sessionTotal = List.length items
        }


resetCurrent : Model -> ( Model, Cmd Msg )
resetCurrent current =
    let
        -- The partner is for one Item: the next one starts without it.
        model =
            withoutPartner current
    in
    case currentItem model of
        Nothing ->
            ( { model | body = Nothing }, Cmd.none )

        Just item ->
            -- Project and Action both start empty; "Use title" beside each fills in the Item's title.
            -- A prefilled Project made one of every Item, a recording's file name included.
            send (LoadBody item.id)
                (Command.ReadInboxBody item.id)
                { model
                    | seconds = decisionSeconds
                    , body = Nothing
                    , project = Picker.init "" Nothing
                    , context = Picker.init "" Nothing
                    , mode = Picker.init "" Nothing
                    , desiredOutcome = ""
                    , loadedOutcome = Nothing
                    , nextAction = ""
                    , actionStatus = ActionStatus.Next
                    , waitingSince = model.snapshot.today
                    , followUp = ""
                    , energy = Nothing
                    , estimate = Nothing
                    , schedule = { allDay = False, start = "", duration = String.fromInt model.snapshot.settings.defaultDurationMinutes }
                    , someday = False
                    , backlog = False
                    , fileOriginal = False
                    , moreOpen = False
                    , error = Nothing
                }
                |> Tuple.mapSecond (\loadCmd -> Cmd.batch [ loadCmd, focusFormFromTop ])


{-| Focuses the Next Action field, then shows the new Item from its top: whatever
button moved on, the processor would otherwise keep the old Item's scroll position, and
focusing scrolls the field into view.
-}
focusFormFromTop : Cmd Msg
focusFormFromTop =
    Browser.Dom.focus nextActionId
        |> Task.onError (\_ -> Task.succeed ())
        |> Task.andThen (\_ -> Browser.Dom.setViewportOf processorId 0 0)
        |> Task.attempt (\_ -> Focused)


titlePrefill : InboxItem -> String
titlePrefill item =
    String.left 100 item.title


{-| The two shortcuts the processor answers from anywhere inside it.
-}
type Chord
    = ProcessChord
    | DeleteChord


{-| ⌘/Ctrl+Shift+Backspace deletes and moves on. Plain ⌘/Ctrl+Backspace is left
alone, because it deletes text in a field. ⌘/Ctrl+Enter, which processes, comes
through `Ui.onModEnter`, since Obsidian's keymap takes ⌘+Enter first.
-}
onProcessorChord : Html.Attribute Msg
onProcessorChord =
    Html.Events.custom "keydown"
        (Decode.map4
            (\key meta ctrl shift ->
                let
                    modifier =
                        meta || ctrl
                in
                if modifier && shift && key == "Backspace" then
                    Decode.succeed { message = ProcessorChord DeleteChord, stopPropagation = True, preventDefault = True }

                else
                    Decode.fail "not a processor shortcut"
            )
            (Decode.field "key" Decode.string)
            (Decode.field "metaKey" Decode.bool)
            (Decode.field "ctrlKey" Decode.bool)
            (Decode.field "shiftKey" Decode.bool)
            |> Decode.andThen identity
        )


{-| Keys pressed on the row itself; a key on one of its buttons is that button's.
The arrows only move the selection: moving focus scrolls the list when the new
row is out of view, so the browser's own arrow scrolling is cancelled.
-}
onRowKey : InboxItemId -> Html.Attribute Msg
onRowKey itemId =
    Html.Events.preventDefaultOn "keydown"
        (Decode.at [ "target", "id" ] Decode.string
            |> Decode.andThen
                (\targetId ->
                    if targetId == rowId itemId then
                        Decode.map (\key -> ( RowKey itemId key, key == ArrowDown || key == ArrowUp || key == Character " " )) Ui.keyDecoder

                    else
                        Decode.fail "key on a child of the row"
                )
        )


nextActionId : String
nextActionId =
    "dg-inbox-next-action"


rowId : InboxItemId -> String
rowId itemId =
    "dg-inbox-row-" ++ itemId


focus : String -> Cmd Msg
focus domId =
    Browser.Dom.focus domId |> Task.attempt (\_ -> Focused)


listId : String
listId =
    "dg-inbox-list"


processorId : String
processorId =
    "dg-inbox-processor"


{-| Focuses a row, scrolling the list only as far as needed to show it, as a mail
client does. Focus alone would scroll an out-of-view row to the middle of the list.
-}
focusRow : Maybe InboxItemId -> Cmd Msg
focusRow maybeId =
    case maybeId of
        Nothing ->
            Cmd.none

        Just itemId ->
            Task.map3 revealRow
                (Browser.Dom.getElement (rowId itemId))
                (Browser.Dom.getElement listId)
                (Browser.Dom.getViewportOf listId)
                |> Task.andThen identity
                |> Task.andThen (\_ -> Browser.Dom.focus (rowId itemId))
                |> Task.attempt (\_ -> Focused)


revealRow : Browser.Dom.Element -> Browser.Dom.Element -> Browser.Dom.Viewport -> Task.Task Browser.Dom.Error ()
revealRow row list viewport =
    let
        top =
            row.element.y - list.element.y

        bottom =
            top + row.element.height

        scrollTop =
            viewport.viewport.y
    in
    if top < 0 then
        Browser.Dom.setViewportOf listId 0 (scrollTop + top)

    else if bottom > viewport.viewport.height then
        Browser.Dom.setViewportOf listId 0 (scrollTop + bottom - viewport.viewport.height)

    else
        Task.succeed ()


{-| The Item the list's reading pane shows: the selected row, or the first one
until a row is selected or after the selected one has gone.
-}
selectedItem : Model -> Maybe InboxItem
selectedItem model =
    let
        items =
            listedItems model
    in
    case List.filter (\item -> Just item.id == model.selected) items of
        item :: _ ->
            Just item

        [] ->
            List.head items


{-| Loads the reading pane's text whenever the shown Item changes.
-}
withPreview : ( Model, Cmd Msg ) -> ( Model, Cmd Msg )
withPreview ( model, cmd ) =
    case ( model.processing, selectedItem model ) of
        ( False, Just item ) ->
            if model.previewRequested == Just item.id then
                ( model, cmd )

            else
                send (LoadPreview item.id) (Command.ReadInboxBody item.id) { model | previewRequested = Just item.id }
                    |> Tuple.mapSecond (\loadCmd -> Cmd.batch [ cmd, loadCmd ])

        _ ->
            ( model, cmd )


{-| The rows the list shows, in order: the search narrows them.
-}
listedItems : Model -> List InboxItem
listedItems model =
    sortedItems model.snapshot.inboxItems
        |> List.filter (\item -> Ui.matches model.search [ item.title ])


adjacentRow : Int -> InboxItemId -> Model -> Maybe InboxItemId
adjacentRow offset itemId model =
    let
        ids =
            List.map .id (listedItems model)
    in
    indexOfId itemId ids
        |> Maybe.andThen (\index -> List.drop (index + offset) ids |> List.head)


{-| The row that takes a deleted row's place: the one after it, or else the one before.
-}
neighbourRow : InboxItemId -> Model -> Maybe InboxItemId
neighbourRow itemId model =
    case adjacentRow 1 itemId model of
        Just next ->
            Just next

        Nothing ->
            adjacentRow -1 itemId model


indexOfId : InboxItemId -> List InboxItemId -> Maybe Int
indexOfId wanted ids =
    ids
        |> List.indexedMap Tuple.pair
        |> List.filter (\( _, id ) -> id == wanted)
        |> List.head
        |> Maybe.map Tuple.first


send : Pending -> Command -> Model -> ( Model, Cmd Msg )
send pending command model =
    let
        ( requestId, requests ) =
            Host.issue pending model.requests
    in
    ( { model | requests = requests }, inboxToHost (Host.envelope requestId (Command.encode command)) )


{-| Processes an Item and moves straight on to the next one while the host writes,
so a slow vault never holds up the Inbox. A failure brings the Item back.
-}
processAndMoveOn : InboxItemId -> Command -> Model -> ( Model, Cmd Msg )
processAndMoveOn itemId command model =
    let
        ( sent, sendCmd ) =
            send (Working itemId) command model

        path =
            List.filter (\item -> item.id == itemId) model.hostSnapshot.inboxItems
                |> List.head
                |> Maybe.map (\item -> item.file.path)
                |> Maybe.withDefault ""

        setAside =
            Dict.insert itemId path sent.setAside

        moved =
            { sent | setAside = setAside, snapshot = withoutSetAside setAside sent.hostSnapshot }

        ( next, resetCmd ) =
            if model.processing then
                resetCurrent moved

            else
                ( moved, Cmd.none )
    in
    ( next, Cmd.batch [ sendCmd, resetCmd ] )


withoutSetAside : Dict InboxItemId String -> Snapshot -> Snapshot
withoutSetAside setAside snapshot =
    if Dict.isEmpty setAside then
        snapshot

    else
        let
            paths =
                Set.fromList (Dict.values setAside)

            hidden item =
                Dict.member item.id setAside || Set.member item.file.path paths
        in
        { snapshot | inboxItems = List.filter (not << hidden) snapshot.inboxItems }


{-| One command per Item at a time: a second click while a write is in flight is a slip.
-}
sendForItem : InboxItemId -> Command -> Model -> ( Model, Cmd Msg )
sendForItem itemId command model =
    if Set.member itemId (busyItems model) then
        ( model, Cmd.none )

    else
        send (Working itemId) command model


{-| The Items with a write in flight, read straight from the requests still open.
-}
busyItems : Model -> Set InboxItemId
busyItems model =
    Host.pending model.requests
        |> List.map
            (\pending ->
                case pending of
                    Working itemId ->
                        [ itemId ]

                    TrashMany itemIds ->
                        itemIds

                    _ ->
                        []
            )
        |> List.concat
        |> Set.fromList



-- HOST EVENTS


type HostEvent
    = SnapshotEvent Snapshot
    | StartProcessingEvent (Maybe InboxItemId)
    | ProjectIssuesEvent Int
    | PartnerAvailableEvent Bool
    | TranscribeAvailableEvent Bool
    | Replied Host.Outcome


receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    case Decode.decodeValue hostEventDecoder value of
        Ok (SnapshotEvent hostSnapshot) ->
            let
                -- An Item stays set aside until its file has left the Inbox. Keyed by path, since
                -- a capture half-way through becoming an Action briefly reads as another Item.
                setAside =
                    Dict.filter (\_ path -> List.any (\item -> item.file.path == path) hostSnapshot.inboxItems) model.setAside

                snapshot =
                    withoutSetAside setAside hostSnapshot

                present =
                    Set.fromList (List.map .id snapshot.inboxItems)

                next =
                    { model
                        | snapshot = snapshot
                        , hostSnapshot = hostSnapshot
                        , setAside = setAside
                        , checked = Set.intersect present model.checked
                    }

                arrived =
                    model.requested |> Maybe.andThen (\wanted -> indexOf wanted (sortedItems snapshot.inboxItems))
            in
            case arrived of
                Just cursor ->
                    resetCurrent
                        { next
                            | processing = True
                            , cursor = cursor
                            , requested = Nothing
                            , sessionTotal = List.length snapshot.inboxItems
                        }

                Nothing ->
                    let
                        previousId =
                            currentItem model |> Maybe.map .id

                        nextId =
                            currentItem next |> Maybe.map .id
                    in
                    if model.processing && previousId /= nextId then
                        resetCurrent next

                    else
                        ( next, Cmd.none )

        Ok (ProjectIssuesEvent count) ->
            ( { model | projectIssues = count }, Cmd.none )

        Ok (TranscribeAvailableEvent available) ->
            ( { model | transcribeAvailable = available }, Cmd.none )

        Ok (PartnerAvailableEvent available) ->
            if available then
                ( { model | partnerAvailable = True }, Cmd.none )

            else
                ( withoutPartner { model | partnerAvailable = False }, Cmd.none )

        Ok (StartProcessingEvent maybeId) ->
            -- Opening the processor again is a no-op, but naming an Item always moves to it.
            if model.processing && maybeId == Nothing then
                ( model, Cmd.none )

            else
                enterProcessing maybeId model

        Ok (Replied outcome) ->
            let
                ( pending, requests ) =
                    Host.resolve outcome.requestId model.requests

                next =
                    { model | requests = requests }
            in
            case ( outcome.result, Maybe.withDefault IgnoreReply pending ) of
                ( Err message, Working itemId ) ->
                    -- Processing failed, so the Item comes back to the Inbox with the reason.
                    let
                        setAside =
                            Dict.remove itemId next.setAside

                        title =
                            List.filter (\item -> item.id == itemId) next.hostSnapshot.inboxItems
                                |> List.head
                                |> Maybe.map (\item -> "Could not process “" ++ item.title ++ "”: ")
                                |> Maybe.withDefault ""
                    in
                    ( { next
                        | error = Just (title ++ message)
                        , setAside = setAside
                        , snapshot = withoutSetAside setAside next.hostSnapshot
                      }
                    , Cmd.none
                    )

                ( Err message, TrashMany itemIds ) ->
                    -- The delete failed, so the Items come back to the list with the reason.
                    let
                        setAside =
                            List.foldl Dict.remove next.setAside itemIds
                    in
                    ( { next
                        | error = Just ("Could not delete the Inbox Items: " ++ message)
                        , setAside = setAside
                        , snapshot = withoutSetAside setAside next.hostSnapshot
                      }
                    , Cmd.none
                    )

                ( Err message, Transcribe itemId ) ->
                    ( { next | transcripts = Dict.insert itemId (TranscribeFailed message) next.transcripts }, Cmd.none )

                ( Ok resultValue, Transcribe itemId ) ->
                    ( { next
                        | transcripts =
                            Dict.insert itemId
                                (Decode.decodeValue Decode.string resultValue
                                    |> Result.map Transcribed
                                    |> Result.withDefault (TranscribeFailed "The transcript couldn't be read.")
                                )
                                next.transcripts
                      }
                    , Cmd.none
                    )

                ( Err message, PartnerReply itemId generation ) ->
                    ( updatePartner itemId generation (\partner -> { partner | asking = False, problem = Just message }) next, Cmd.none )

                ( Err message, _ ) ->
                    ( { next | error = Just message }, Cmd.none )

                ( Ok resultValue, PartnerReply itemId generation ) ->
                    case Decode.decodeValue adviceDecoder resultValue of
                        Ok advice ->
                            ( updatePartner itemId generation (\partner -> { partner | asking = False, advice = Just advice }) next, Cmd.none )

                        Err _ ->
                            ( updatePartner itemId generation
                                (\partner -> { partner | asking = False, problem = Just "The partner's answer couldn't be read." })
                                next
                            , Cmd.none
                            )

                ( Ok resultValue, LoadBody itemId ) ->
                    if (currentItem model |> Maybe.map .id) == Just itemId then
                        ( { next | body = Just (loadedBody itemId resultValue) }, Cmd.none )

                    else
                        ( next, Cmd.none )

                ( Ok resultValue, LoadOutcome projectId ) ->
                    let
                        vision =
                            Decode.decodeValue Decode.string resultValue |> Result.withDefault ""

                        stillChosen =
                            (Picker.selection next.project |> Maybe.map .id) == Just projectId

                        -- Filled only while nothing was typed in the meantime.
                        free =
                            String.isEmpty (String.trim next.desiredOutcome)
                    in
                    if stillChosen && free && not (String.isEmpty (String.trim vision)) then
                        ( { next | desiredOutcome = vision, loadedOutcome = Just { projectId = projectId, text = vision } }, Cmd.none )

                    else
                        ( next, Cmd.none )

                ( Ok resultValue, LoadPreview itemId ) ->
                    if next.previewRequested == Just itemId then
                        ( { next | preview = Just (loadedBody itemId resultValue) }, Cmd.none )

                    else
                        ( next, Cmd.none )

                ( Ok _, _ ) ->
                    ( { next | error = Nothing }, Cmd.none )

        Err error ->
            ( { model | error = Just (Decode.errorToString error) }, Cmd.none )


{-| An Item's text as the host read it, the GitHub pull request it links, named like
`dragonglass#123`, which offers + Review while processing, and where a newsletter
issue it links is from, which offers + Read.
-}
type alias LoadedBody =
    { itemId : InboxItemId, text : String, pullRequest : Maybe String, newsletter : Maybe String }


loadedBody : InboxItemId -> Decode.Value -> LoadedBody
loadedBody itemId value =
    Decode.decodeValue
        (Decode.map3 (LoadedBody itemId)
            (Decode.field "text" Decode.string)
            (Decode.field "pullRequest" (Decode.nullable Decode.string))
            (Decode.oneOf [ Decode.field "newsletter" (Decode.nullable Decode.string), Decode.succeed Nothing ])
        )
        value
        |> Result.withDefault { itemId = itemId, text = "", pullRequest = Nothing, newsletter = Nothing }



-- VIEW


view : Model -> Html Msg
view model =
    div [ classList [ ( "dg-view dg-inbox-view", True ), ( "is-processing", model.processing ) ] ]
        [ if model.processing then
            header [ class "dg-view-header" ]
                [ div [ class "dg-view-title" ]
                    [ h2 [] [ text "Process Inbox" ]
                    , span [ class "dg-count" ] [ text (String.fromInt (List.length model.snapshot.inboxItems)) ]
                    ]
                , div [ class "dg-header-actions" ]
                    [ button [ onClick ShowList ] [ text "Back to list" ]
                    , button [ class "mod-cta", onClick (Send IgnoreReply Command.QuickCapture) ] [ text "Capture" ]
                    ]
                ]

          else
            text ""
        , Ui.issuesView (\path -> Send IgnoreReply (Command.OpenFile path)) model.snapshot.issues
        , Ui.maybeView model.error (\message -> div [ class "dg-panel dg-error" ] [ text message ])
        , if model.processing then
            processorView model

          else
            listView model
        , if model.processing then
            text ""

          else
            -- Within the thumb's reach; shown only on a phone.
            button [ class "mod-cta dg-fab", onClick (Send IgnoreReply Command.QuickCapture) ] (Ui.iconLabel "+" "Capture")
        ]


{-| The empty Inbox. It is Inbox zero only once no Project is stuck either: an Active
Project without a next step is a loose end as much as an unprocessed capture.
-}
emptyInbox : Model -> Html Msg
emptyInbox model =
    if model.projectIssues > 0 then
        div [ class "dg-inbox-zero dg-inbox-almost" ]
            [ h3 [] [ text "The Inbox is empty" ]
            , p []
                [ text
                    (Ui.plural model.projectIssues "Project"
                        ++ (if model.projectIssues == 1 then
                                " still needs"

                            else
                                " still need"
                           )
                        ++ " a next step. Once each has one, it’s Inbox zero."
                    )
                ]
            , button [ class "mod-cta", onClick (Send IgnoreReply Command.ShowProjectIssues) ] [ text "Show Project issues" ]
            ]

    else
        inboxZero


{-| Inbox zero, in the list and at the end of processing: a quiet moment worth
marking, so it gets a picture (drawn in `styles.css`) rather than a line of text.
-}
inboxZero : Html msg
inboxZero =
    div [ class "dg-inbox-zero" ]
        [ div [ class "dg-inbox-zero-art", attribute "aria-hidden" "true" ] []
        , h3 [] [ text "Inbox zero" ]
        , p [] [ text "Everything captured has been clarified." ]
        ]


listView : Model -> Html Msg
listView model =
    let
        items =
            listedItems model
    in
    div [ class "dg-inbox-mail" ]
        [ div [ class "dg-toolbar dg-one-bar dg-inbox-toolbar" ]
            [ input [ type_ "search", placeholder "Search Inbox", value model.search, onInput SearchChanged ] []
            , span [ class "dg-shortcut-hint" ]
                [ text
                    ("↑↓ move · ⌫ delete · Enter process · O open · "
                        ++ (if model.mac then
                                "⌘"

                            else
                                "Ctrl"
                           )
                        ++ "-click, Shift-click or Space to pick several"
                    )
                ]
            , button [ class "dg-bar-end", Html.Attributes.disabled (List.isEmpty model.snapshot.inboxItems), onClick (StartProcessing Nothing) ] [ text "Process" ]
            , button [ class "mod-cta dg-bar-new", onClick (Send IgnoreReply Command.QuickCapture) ] [ text "Capture" ]
            ]
        , if Set.isEmpty model.checked then
            text ""

          else
            batchBar model
        , if List.isEmpty model.snapshot.inboxItems then
            emptyInbox model

          else
            -- Keyed, so a row's element stays with its Item: unkeyed, deleting an Item made
            -- the focused element show the Item after the selected one, and a click on it
            -- selected nothing, as the element already had focus.
            Html.Keyed.node "div"
                [ class "dg-inbox-list", id listId, attribute "role" "list" ]
                (if List.isEmpty items then
                    [ ( "", Ui.emptyState Ui.Searching "No Inbox Items match this search" "Try other words, or clear the search." ) ]

                 else
                    List.map (\item -> ( item.id, inboxRow model (selectedItem model |> Maybe.map .id) item )) items
                )
        , Ui.maybeView (selectedItem model) (readingPane model)
        ]


{-| One line per Item, as in a mail client: a click or the arrow keys select it
for the reading pane, a double click opens it.
-}
inboxRow : Model -> Maybe InboxItemId -> InboxItem -> Html Msg
inboxRow model selectedId item =
    let
        isChecked =
            Set.member item.id model.checked
    in
    article
        [ classList
            [ ( "dg-inbox-row", True )
            , ( "is-selected", selectedId == Just item.id )
            , ( "is-checked", isChecked )
            ]
        , attribute "role" "listitem"
        , attribute "aria-current" (Ui.boolAttribute (selectedId == Just item.id))
        , id (rowId item.id)
        , tabindex 0
        , onRowKey item.id
        , Html.Events.on "focusin" (Decode.succeed (SelectRow item.id))
        , Html.Events.on "click" (Decode.map (ClickRow item.id) (clickKindDecoder model.mac))
        , Html.Events.on "dblclick" (Decode.succeed (Send IgnoreReply (Command.OpenFile item.file.path)))
        ]
        [ if isChecked then
            Ui.srOnly "Picked"

          else
            text ""
        , if isImage item.file.extension then
            -- The picture itself says more than its file name; decorative, since the title follows.
            img [ class "dg-inbox-row-thumb", src item.resourceUrl, alt "", attribute "loading" "lazy" ] []

          else
            text ""
        , span [ class "dg-inbox-row-title" ] [ text item.title ]
        , span [ class "dg-inbox-meta" ] [ text (itemMeta item) ]
        ]


{-| What can be done to the picked rows at once, shown while there are any.
-}
batchBar : Model -> Html Msg
batchBar model =
    let
        count =
            Set.size model.checked
    in
    div [ class "dg-panel dg-batch-bar dg-inbox-batch-bar", attribute "role" "toolbar" ]
        [ span [ class "dg-batch-count" ] [ strong [] [ text (String.fromInt count) ], text " selected" ]
        , button [ class "dg-batch-delete", onClick DeleteChecked ] [ text ("Delete " ++ String.fromInt count) ]
        , button [ onClick ClearChecked ] [ text "Clear" ]
        ]


{-| An Item's note, rendered by Obsidian as it would show in the note itself.
-}
markdownView : String -> String -> InboxItem -> Html Msg
markdownView className markdown item =
    node "dg-markdown"
        [ class (className ++ " markdown-rendered")
        , attribute "data-markdown" markdown
        , attribute "data-source-path" item.file.path
        ]
        []


{-| An Item that is an image file, shown whole; a click opens it in Obsidian.
-}
imageView : String -> InboxItem -> Html Msg
imageView className item =
    div [ class (className ++ " dg-inbox-image") ]
        [ button [ class "dg-inbox-image-open dg-flat-button", onClick (Send IgnoreReply (Command.OpenFile item.file.path)) ]
            [ img [ src item.resourceUrl, alt item.title ] []
            , Ui.srOnly ("Open " ++ item.file.name)
            ]
        ]


{-| The selected Item in full, below the list, with what can be done to it.
-}
readingPane : Model -> InboxItem -> Html Msg
readingPane model item =
    let
        busy =
            Set.member item.id (busyItems model)

        body =
            case model.preview of
                Just loaded ->
                    if loaded.itemId == item.id then
                        Just loaded.text

                    else
                        Nothing

                Nothing ->
                    Nothing
    in
    section [ class "dg-inbox-reading" ]
        [ div [ class "dg-inbox-reading-heading" ]
            [ div [] [ h3 [] [ text item.title ], span [ class "dg-inbox-meta" ] [ text (itemMeta item) ] ]
            , div [ class "dg-inbox-row-actions" ]
                (mailButton item
                    ++ [ button [ onClick (Send IgnoreReply (Command.OpenFile item.file.path)) ]
                            [ text
                                (if item.file.extension == "md" then
                                    "Open note"

                                 else
                                    "Open file"
                                )
                            ]
                       , button [ class "mod-cta", Html.Attributes.disabled busy, onClick (StartProcessing (Just item.id)) ] [ text "Process" ]
                       , button [ class "dg-quiet-danger", Html.Attributes.disabled busy, onClick (DeleteItem item.id) ] [ text "Delete" ]
                       ]
                )
            ]
        , if isAudio item.file.extension then
            audio [ class "dg-inbox-audio", controls True, preload "metadata", src item.resourceUrl ] []

          else if isImage item.file.extension then
            imageView "dg-inbox-reading-body" item

          else
            case body of
                Nothing ->
                    div [ class "dg-inbox-reading-body is-empty" ] [ text "Loading…" ]

                Just "" ->
                    div [ class "dg-inbox-reading-body is-empty" ] [ text "No additional notes." ]

                Just textBody ->
                    markdownView "dg-inbox-reading-body" textBody item
        ]


{-| For an Item imported from email, a way back to the message in Apple Mail.
-}
mailButton : InboxItem -> List (Html Msg)
mailButton item =
    case item.messageId of
        Just _ ->
            [ button [ class "dg-mail-open", onClick (Send IgnoreReply (Command.OpenMail item.id)) ] [ text "✉ Open in Mail" ] ]

        Nothing ->
            []


itemMeta : InboxItem -> String
itemMeta item =
    Date.display item.created
        ++ (if String.isEmpty item.createdTime then
                ""

            else
                " " ++ item.createdTime
           )
        ++ (if item.legacyAction then
                " · Legacy Inbox Action"

            else
                ""
           )


{-| A processor shortcut as its button shows it, and as `aria-keyshortcuts` names it.
-}
shortcut : Model -> Chord -> { label : String, keys : String }
shortcut model chord =
    case ( chord, model.mac ) of
        ( ProcessChord, True ) ->
            { label = "⌘↵", keys = "Meta+Enter" }

        ( ProcessChord, False ) ->
            { label = "Ctrl+Enter", keys = "Control+Enter" }

        ( DeleteChord, True ) ->
            { label = "⌘⇧⌫", keys = "Meta+Shift+Backspace" }

        ( DeleteChord, False ) ->
            { label = "Ctrl+Shift+Backspace", keys = "Control+Shift+Backspace" }


{-| A button's label with its shortcut beside it. The shortcut is hidden from screen
readers, which hear it through `aria-keyshortcuts` instead.
-}
withShortcut : Model -> Chord -> String -> List (Html.Attribute Msg) -> Html Msg
withShortcut model chord label attributes =
    let
        keys =
            shortcut model chord
    in
    button (attribute "aria-keyshortcuts" keys.keys :: attributes)
        [ span [] [ text label ]
        , Html.kbd [ class "dg-shortcut", attribute "aria-hidden" "true" ] [ text keys.label ]
        ]


processorView : Model -> Html Msg
processorView model =
    case currentItem model of
        Nothing ->
            emptyInbox model

        Just item ->
            let
                processed =
                    max 0 (model.sessionTotal - List.length model.snapshot.inboxItems)

                decision =
                    disposition model

                busy =
                    Set.member item.id (busyItems model)

                -- The Item's text, once it has loaded.
                current =
                    model.body
                        |> Maybe.andThen
                            (\loaded ->
                                if loaded.itemId == item.id then
                                    Just loaded

                                else
                                    Nothing
                            )

                -- The GitHub pull request the Item links.
                pullRequest =
                    current |> Maybe.andThen .pullRequest

                -- Where a newsletter issue the Item links is from.
                newsletter =
                    current |> Maybe.andThen .newsletter

                progress =
                    if model.sessionTotal == 0 then
                        0

                    else
                        toFloat processed / toFloat model.sessionTotal * 100
            in
            div [ id processorId, class "dg-processor", onProcessorChord, Ui.onModEnter (ProcessorChord ProcessChord) ]
                [ div [ class "dg-workflow-progress" ]
                    [ span [] [ text (String.fromInt processed ++ " / " ++ String.fromInt model.sessionTotal ++ " processed") ]
                    , if model.projectIssues > 0 then
                        -- Processing may give a stuck Project its next step; this shows which are.
                        button [ class "dg-flat-button dg-inbox-project-issues", onClick (Send IgnoreReply Command.ShowProjectIssues) ]
                            [ text ("⚑ " ++ Ui.plural model.projectIssues "Project issue") ]

                      else
                        text ""
                    , span [ classList [ ( "is-overdue", model.seconds == 0 ) ] ] [ text (Ui.timer model.seconds) ]
                    ]
                , div [ class "dg-progress-track" ] [ span [ style "width" (String.fromFloat progress ++ "%") ] [] ]
                , itemCard model item
                , partnerPanel model item
                , processingForm model item
                , if model.seconds == 0 then
                    div [ class "dg-warning" ] [ text "Two minutes elapsed. Make the smallest clear decision and keep moving." ]

                  else
                    text ""

                -- Stays at the bottom of the view while the form scrolls, so the outcome is always in sight.
                , section [ class "dg-processor-action" ]
                    [ p [ classList [ ( "dg-processor-outcome", True ), ( "is-ready", List.isEmpty decision.missing ) ], attribute "aria-live" "polite" ]
                        [ span [] [ text "Outcome" ]
                        , strong [] [ text decision.label ]
                        , if List.isEmpty decision.missing then
                            text ""

                          else
                            small [ class "dg-processor-missing" ] [ text ("Still needs " ++ spokenList decision.missing) ]
                        , if isNote item || model.fileOriginal then
                            text ""

                          else
                            small [] [ text ("The " ++ captureName item ++ " then goes to the trash. Tick “Keep as reference” to keep it.") ]
                        ]
                    , div [ class "dg-processor-buttons" ]
                        [ withShortcut model
                            DeleteChord
                            "Delete & Next"
                            [ class "dg-processor-delete"
                            , Html.Attributes.disabled busy
                            , onClick (DeleteItem item.id)
                            ]
                        , Ui.maybeView pullRequest
                            (\label ->
                                button [ Html.Attributes.disabled busy, onClick (ReviewPullRequest item.id) ]
                                    [ text ("+ Review " ++ label) ]
                            )
                        , Ui.maybeView newsletter
                            (\source ->
                                button [ Html.Attributes.disabled busy, onClick (ReadNewsletter item.id) ]
                                    [ text ("+ Read " ++ source) ]
                            )
                        , withShortcut model
                            ProcessChord
                            "Process"
                            [ class "mod-cta"
                            , Html.Attributes.disabled (not (List.isEmpty decision.missing) || busy)
                            , onClick ProcessItem
                            ]
                        ]
                    ]
                ]


{-| The processing partner for this Item: a button until it is asked, then its advice.
-}
partnerPanel : Model -> InboxItem -> Html Msg
partnerPanel model item =
    let
        -- Asked before the Item's text has loaded, the partner would see only its title.
        partnerOff =
            div [ class "dg-inbox-partner is-off" ]
                [ button [ Html.Attributes.disabled (Maybe.map .itemId model.body /= Just item.id), onClick StartPartner ]
                    [ text "Ask partner about this Item" ]
                ]
    in
    case ( model.partnerAvailable, model.partner ) of
        ( False, _ ) ->
            text ""

        ( True, Just partner ) ->
            -- A partner for another Item is on its way out; this one starts off.
            if partner.itemId == item.id then
                partnerView partner

            else
                partnerOff

        ( True, Nothing ) ->
            partnerOff


partnerView : Partner -> Html Msg
partnerView partner =
    section [ class "dg-inbox-partner", attribute "aria-labelledby" "dg-inbox-partner-heading" ]
        [ div [ class "dg-inbox-partner-heading" ]
            [ h3 [ id "dg-inbox-partner-heading" ] [ text "Partner" ]
            , div [ class "dg-inbox-partner-buttons" ]
                [ button [ Html.Attributes.disabled partner.asking, onClick AskPartnerAgain ] [ text "Check again" ]
                , button [ onClick StopPartner ] [ text "Stop" ]
                ]
            ]
        , p [ class "dg-inbox-partner-status", attribute "aria-live" "polite" ]
            [ text
                (case ( partner.asking, partner.problem ) of
                    ( True, _ ) ->
                        "Thinking…"

                    ( False, Just problem ) ->
                        "⚠ " ++ problem

                    ( False, Nothing ) ->
                        ""
                )
            ]
        , Ui.maybeView partner.advice (adviceView partner.askedAction)
        ]


adviceView : String -> Advice -> Html Msg
adviceView askedAction advice =
    let
        verdict =
            case ( advice.actionable, advice.nonActionable ) of
                ( "no", Just where_ ) ->
                    "Not actionable: " ++ where_ ++ ". "

                ( "no", Nothing ) ->
                    "Not actionable. "

                ( "unclear", _ ) ->
                    "Unclear whether it's actionable. "

                _ ->
                    ""
    in
    div [ class "dg-inbox-partner-advice" ]
        [ if String.isEmpty (verdict ++ advice.summary) then
            text ""

          else
            p [] [ text (verdict ++ advice.summary) ]
        , if List.isEmpty advice.suggestions then
            text ""

          else
            ul [ class "dg-inbox-partner-suggestions" ] (List.map suggestionView advice.suggestions)
        , Ui.maybeView advice.check (checkView askedAction)
        ]


suggestionView : Suggestion -> Html Msg
suggestionView suggestion =
    let
        details =
            [ suggestion.project
                |> Maybe.map
                    (\name ->
                        if suggestion.newProject then
                            "New Project: " ++ name

                        else
                            "Project: " ++ name
                    )
            , suggestion.context |> Maybe.map (\context -> "Context: " ++ context)
            , suggestion.mode |> Maybe.map (\mode -> "Mode: " ++ mode)
            ]
                |> List.filterMap identity
    in
    li [ class "dg-inbox-partner-suggestion" ]
        [ div []
            [ strong [] [ text suggestion.action ]
            , if List.isEmpty details then
                text ""

              else
                small [] [ text (String.join " · " details) ]
            , if String.isEmpty suggestion.why then
                text ""

              else
                small [] [ text suggestion.why ]
            ]
        , button [ class "dg-partner-add", onClick (UseSuggestion suggestion) ] (Ui.iconLabel "Use" ("Use “" ++ suggestion.action ++ "”"))
        ]


checkView : String -> Check -> Html Msg
checkView askedAction check =
    let
        verdict =
            case check.verdict of
                "good" ->
                    "✓ Small and real progress"

                "too-big" ->
                    "⚠ Too big"

                "no-progress" ->
                    "⚠ No progress when done"

                _ ->
                    "⚠ Vague"
    in
    div [ classList [ ( "dg-inbox-partner-check", True ), ( "is-good", check.verdict == "good" ) ] ]
        [ h4 [] [ text ("Your Action: “" ++ askedAction ++ "”") ]
        , p []
            [ strong [] [ text verdict ]
            , if String.isEmpty check.note then
                text ""

              else
                text (" — " ++ check.note)
            ]
        , Ui.maybeView check.better
            (\better ->
                div [ class "dg-inbox-partner-suggestion" ]
                    [ div [] [ strong [] [ text better ] ]
                    , button [ class "dg-partner-add", onClick (UseBetterAction better) ] (Ui.iconLabel "Use" ("Use “" ++ better ++ "”"))
                    ]
            )
        ]


{-| A recording's transcript, or the button that makes one. It is only shown, never saved.
-}
transcriptView : Model -> InboxItem -> Html Msg
transcriptView model item =
    let
        transcribeButton label =
            button [ class "dg-inbox-transcribe", onClick (TranscribeItem item.id) ] [ text label ]
    in
    case ( Dict.get item.id model.transcripts, model.transcribeAvailable ) of
        ( Just Transcribing, _ ) ->
            p [ class "dg-inbox-transcript-status", attribute "aria-live" "polite" ] [ text "Transcribing…" ]

        ( Just (Transcribed transcript), _ ) ->
            section [ class "dg-inbox-transcript", attribute "aria-labelledby" "dg-inbox-transcript-heading" ]
                [ h4 [ id "dg-inbox-transcript-heading" ] [ text "Transcript (not saved)" ]
                , p [] [ text transcript ]
                ]

        ( Just (TranscribeFailed problem), available ) ->
            div [ class "dg-inbox-transcript-status", attribute "aria-live" "polite" ]
                [ span [] [ text ("⚠ " ++ problem) ]
                , if available then
                    transcribeButton "Try again"

                  else
                    text ""
                ]

        ( Nothing, True ) ->
            div [ class "dg-inbox-transcript-status" ] [ transcribeButton "Transcribe" ]

        ( Nothing, False ) ->
            p [ class "dg-inbox-transcript-status" ]
                [ text "Transcribing isn't set up on this device. On a Mac, choose a model under “Transcribing voice memos” in Dragonglass's settings." ]


itemCard : Model -> InboxItem -> Html Msg
itemCard model item =
    let
        body =
            case model.body of
                Just loaded ->
                    if loaded.itemId == item.id then
                        loaded.text

                    else
                        ""

                Nothing ->
                    ""
    in
    section [ class "dg-processor-card" ]
        [ div [ class "dg-processor-heading" ]
            [ div [] [ h3 [] [ text item.title ], span [] [ text (itemMeta item) ] ]
            , div [ class "dg-processor-heading-actions" ]
                (mailButton item
                    ++ [ button [ onClick (Send IgnoreReply (Command.OpenFile item.file.path)) ]
                            [ text
                                (if item.file.extension == "md" then
                                    "Open note"

                                 else
                                    "Open file"
                                )
                            ]
                       ]
                )
            ]
        , if isAudio item.file.extension then
            div [ class "dg-inbox-recording" ]
                [ audio [ class "dg-inbox-audio", controls True, preload "metadata", src item.resourceUrl ] []
                , transcriptView model item
                ]

          else if isImage item.file.extension then
            imageView "dg-inbox-preview" item

          else if String.isEmpty body then
            div [ class "dg-inbox-preview is-empty" ] [ text "No additional notes." ]

          else
            markdownView "dg-inbox-preview" body item
        , label [ class "dg-processing-toggle dg-inbox-file-toggle" ]
            [ span [] [ text "Keep as reference" ]
            , input [ type_ "checkbox", checked model.fileOriginal, onCheck SetFileOriginal ] []
            , small [] [ text (fileOriginalHint model item) ]
            ]
        ]


processingForm : Model -> InboxItem -> Html Msg
processingForm model item =
    let
        -- A Waiting Action is someone else's to move, so it has no context or energy.
        waiting =
            model.actionStatus == ActionStatus.Waiting
    in
    section [ class "dg-processing-form" ]
        [ div [ class "dg-processing-grid" ]
            ([ div [ classList [ ( "dg-processing-field", True ), ( "is-wide", waiting ) ] ]
                [ div [ class "dg-processing-field-heading" ]
                    [ span [ class "dg-processing-label-with-link" ]
                        [ label [ for nextActionId ] [ text "Action" ]
                        , button [ class "dg-flat-button dg-processing-use-title", onClick UseTitleAsAction ] [ text "(Use title)" ]
                        ]
                    ]
                , input [ id nextActionId, value model.nextAction, placeholder "What is the next physical Action?", onInput NextActionChanged ] []
                , small [] [ text (actionHint model.actionStatus) ]
                ]
             , -- The slot stays when the field goes: the fields after it keep their elements, and the status its focus.
               if waiting then
                text ""

               else
                div [ class "dg-processing-field" ]
                    [ div [ class "dg-processing-field-heading" ] [ span [] [ text "Context" ] ]
                    , Picker.view (contextPicker model) (contextSuggestions model) model.context
                    , small [] [ text "Required for this Action." ]
                    ]
             , div [ class "dg-processing-field is-wide" ]
                 [ div [ class "dg-processing-field-heading" ]
                     [ span [ class "dg-processing-label-with-link" ]
                         [ label [ for projectInputId ] [ text "Project" ]
                         , if isNote item then
                             button [ class "dg-flat-button dg-processing-use-title", onClick UseTitleAsProject ]
                                 [ text "(Use title)", Ui.srOnly " as a new Project's name" ]

                           else
                             -- The title is a file name.
                             text ""
                         ]
                     ]
                 , Picker.view (projectPicker model) (projectSuggestions model) model.project
                 , projectLocation model
                 , div [ class "dg-processing-toggles" ]
                     [ label [ class "dg-processing-inline-toggle" ]
                         [ input [ type_ "checkbox", checked model.backlog, onCheck SetBacklog ] [], span [] [ text "Backlog" ] ]
                     , label [ class "dg-processing-inline-toggle" ]
                         [ input [ type_ "checkbox", checked model.someday, onCheck SetSomeday ] [], span [] [ text "Someday/Maybe" ] ]
                     ]
                 , small [] [ text "Optional. Choose a Project or type a new name. Type “>” after a Project to start a sub-project below it." ]
                 ]
             , processingField True
                 "Desired outcome"
                 "Loaded from an existing Project when you choose it, and saved back if you change it. A new Project starts with it."
                 [ textarea [ value model.desiredOutcome, placeholder "What will be true when this Project is complete?", onInput DesiredOutcomeChanged ] [] ]
             , processingField False
                 "Action status"
                 "Choose Next, Waiting, or Calendar."
                 [ Ui.labelled "Action status" (actionStatusSelect model.actionStatus) ]
             ]
                ++ waitingFields model
                ++ scheduleFields model
                ++ (if waiting then
                        []

                    else if model.moreOpen then
                        [ div [ class "dg-processing-field" ]
                            [ div [ class "dg-processing-field-heading" ] [ span [] [ text "Mode" ] ]
                            , Picker.view modePicker (modeSuggestions model) model.mode
                            , small [] [ text "Optional. The state of mind it suits." ]
                            ]
                        , processingField False
                            "Energy"
                            "Optional. How much energy the Action takes."
                            [ energySelect model.energy ]
                        , processingField False
                            "Estimate"
                            "Optional. Roughly how long the Action takes."
                            [ estimateSelect model.estimate ]
                        ]

                    else
                        [ button [ type_ "button", class "dg-processing-more dg-flat-button is-wide", onClick ShowMore ]
                            [ text "+ Mode, energy, estimate" ]
                        ]
                   )
            )
        ]


energySelect : Maybe Energy -> Html Msg
energySelect current =
    Ui.labelled "Energy"
        (select [ tabindex 0, onInput (Energy.fromKey >> EnergyChanged) ]
            (option [ value "", selected (current == Nothing) ] [ text "Normal" ]
                :: List.map
                    (\energy ->
                        option [ value (Energy.key energy), selected (current == Just energy) ]
                            [ text (Energy.symbol energy ++ " " ++ Energy.label energy) ]
                    )
                    Energy.all
            )
        )


estimateSelect : Maybe Int -> Html Msg
estimateSelect current =
    Ui.labelled "Estimate"
        (select [ tabindex 0, onInput (Estimate.fromKey >> EstimateChanged) ]
            (option [ value "", selected (current == Nothing) ] [ text "None" ]
                :: List.map
                    (\minutes -> option [ value (Estimate.key minutes), selected (current == Just minutes) ] [ text (Estimate.withSymbol minutes) ])
                    Estimate.all
            )
        )


processingField : Bool -> String -> String -> List (Html Msg) -> Html Msg
processingField wide name hint children =
    div [ classList [ ( "dg-processing-field", True ), ( "is-wide", wide ) ] ]
        (div [ class "dg-processing-field-heading" ] [ span [] [ text name ] ] :: children ++ [ small [] [ text hint ] ])


actionStatusSelect : ActionStatus -> Html Msg
actionStatusSelect current =
    -- An explicit tab stop: macOS keyboard navigation can leave pop-up menus out of Tab.
    select
        [ tabindex 0
        , value (ActionStatus.key current)
        , onInput
            (\raw ->
                [ ActionStatus.Next, ActionStatus.Waiting, ActionStatus.Scheduled ]
                    |> List.filter (\status -> ActionStatus.key status == raw)
                    |> List.head
                    |> Maybe.map ActionStatusChanged
                    |> Maybe.withDefault (ActionStatusChanged ActionStatus.Next)
            )
        ]
        (List.map
            (\status -> option [ value (ActionStatus.key status), selected (status == current) ] [ text (ActionStatus.label status) ])
            [ ActionStatus.Next, ActionStatus.Waiting, ActionStatus.Scheduled ]
        )


actionHint : ActionStatus -> String
actionHint status =
    case status of
        ActionStatus.Waiting ->
            "A Waiting Action can omit a context."

        ActionStatus.Scheduled ->
            "Choose when this Action belongs on the calendar."

        _ ->
            "Required with a context for Action-producing dispositions."


waitingFields : Model -> List (Html Msg)
waitingFields model =
    if model.actionStatus == ActionStatus.Waiting then
        [ processingField False
            "Waiting since"
            "The day this Action started waiting."
            [ Ui.labelled "Waiting since" (input [ type_ "date", value model.waitingSince, onInput WaitingSinceChanged ] []) ]
        , processingField False
            "Follow up"
            "Optional. From this day the Action is marked for chasing up."
            [ Ui.labelled "Follow up" (input [ type_ "date", value model.followUp, onInput FollowUpChanged ] []) ]
        ]

    else
        []


scheduleFields : Model -> List (Html Msg)
scheduleFields model =
    if model.actionStatus /= ActionStatus.Scheduled then
        []

    else
        [ processingField False
            "All day"
            "Reserve the whole day instead of a time of day."
            [ label [ class "dg-processing-inline-toggle" ]
                [ input [ type_ "checkbox", checked model.schedule.allDay, onCheck SetAllDay ] []
                , span [] [ text "All day" ]
                ]
            ]
        , processingField False
            (if model.schedule.allDay then "Date" else "Date & time")
            (if model.schedule.allDay then "Must happen on this day, at any time." else "Must happen at this local date and time.")
            [ Ui.labelled (if model.schedule.allDay then "Date" else "Date & time")
                (input
                    [ type_ (if model.schedule.allDay then "date" else "datetime-local")
                    , value model.schedule.start
                    , onInput ScheduledStartChanged
                    ]
                    []
                )
            ]
        ]
            ++ (if model.schedule.allDay then
                    []

                else
                    [ processingField False
                        "Duration"
                        "Minutes reserved on the calendar."
                        [ Ui.labelled "Duration" (input [ type_ "number", Html.Attributes.min "1", value model.schedule.duration, onInput ScheduledDurationChanged ] []) ]
                    ]
               )


projectPicker : Model -> Picker.Config Project Msg
projectPicker model =
    Picker.config
        { placeholder = "Search or name a Project…"
        , label = Hierarchy.breadcrumb model.snapshot.projects
        , hint = Hierarchy.area model.snapshot.projects
        , tag = ProjectPicker
        }
        |> Picker.withInputId projectInputId


projectInputId : String
projectInputId =
    "dg-processing-project"


{-| Where the Project field points in the tree: the chosen Project with the Projects
above and below it (each one click away) and a way to start a sub-project; or, for a
typed path, the parent it lands under, or why it can't be created.
-}
projectLocation : Model -> Html Msg
projectLocation model =
    let
        projects =
            model.snapshot.projects

        choose project =
            button [ type_ "button", class "dg-processing-crumb dg-flat-button", onClick (ProjectPicker (Picker.Chose project)) ] [ text project.title ]

        separatorMark =
            span [ class "dg-processing-crumb-separator", attribute "aria-hidden" "true" ] [ text "›" ]

        trail crumbs =
            List.intersperse separatorMark crumbs

        newSubProject parent =
            button [ type_ "button", class "dg-processing-new-sub dg-flat-button", onClick (StartSubProject parent) ]
                [ text ("+ New sub-project of " ++ quoted parent.title) ]
    in
    case selectedProject model of
        Just project ->
            let
                above =
                    Hierarchy.lineage projects project |> List.reverse |> List.drop 1 |> List.reverse

                children =
                    Hierarchy.openChildren projects project

                shown =
                    List.take 8 children
            in
            div [ class "dg-processing-location" ]
                [ div [ class "dg-processing-path" ]
                    (span [ class "dg-processing-location-label" ] [ text "In:" ]
                        :: trail (List.map choose above ++ [ strong [] [ text project.title ] ])
                    )
                , if List.isEmpty children then
                    text ""

                  else
                    div [ class "dg-processing-path" ]
                        (span [ class "dg-processing-location-label" ] [ text "Below:" ]
                            :: List.map choose shown
                            ++ (if List.length children > List.length shown then
                                    [ span [ class "dg-processing-location-more" ] [ text ("+" ++ String.fromInt (List.length children - List.length shown) ++ " more") ] ]

                                else
                                    []
                               )
                        )
                , newSubProject project
                ]

        Nothing ->
            case Hierarchy.typedPath model.project.query projects of
                Hierarchy.Plain _ ->
                    text ""

                Hierarchy.Under parent leaf ->
                    div [ class "dg-processing-location" ]
                        [ div [ class "dg-processing-path" ]
                            (span [ class "dg-processing-location-label" ] [ text "New sub-project in:" ]
                                :: trail
                                    (List.map choose (Hierarchy.lineage projects parent)
                                        ++ (if String.isEmpty leaf then
                                                []

                                            else
                                                [ strong [] [ text leaf ], small [ class "dg-processing-location-new" ] [ text "new" ] ]
                                           )
                                    )
                            )
                        , if String.isEmpty leaf then
                            p [ class "dg-processing-location-note" ] [ text "Now type the sub-project's name." ]

                          else
                            text ""
                        ]

                Hierarchy.NoParent problem ->
                    let
                        typed =
                            Picker.query model.project

                        lastSeparator =
                            String.indexes ">" typed |> List.reverse |> List.head |> Maybe.withDefault 0

                        leaf =
                            String.dropLeft (lastSeparator + 1) typed |> String.trim

                        -- The parent's own name as typed: the last level of what came before “>”.
                        parentName =
                            String.left lastSeparator typed
                                |> String.split ">"
                                |> List.reverse
                                |> List.head
                                |> Maybe.withDefault ""
                                |> String.trim

                        candidates =
                            if String.isEmpty parentName then
                                []

                            else
                                projects
                                    |> List.filter (\candidate -> not (List.member (ProjectStatus.key candidate.status) [ "completed", "cancelled" ]))
                                    |> List.filter (\candidate -> Ui.matches parentName [ candidate.title ])
                                    |> List.sortBy (Hierarchy.breadcrumb projects)
                                    |> List.take 5

                        useParent candidate =
                            button
                                [ type_ "button"
                                , class "dg-processing-crumb dg-flat-button"
                                , onClick (ProjectPicker (Picker.Typed (Hierarchy.breadcrumb projects candidate ++ Hierarchy.separator ++ leaf)))
                                ]
                                [ text (Hierarchy.breadcrumb projects candidate) ]
                    in
                    div [ class "dg-processing-location is-problem" ]
                        [ p [ class "dg-processing-location-note" ] [ text ("⚠ " ++ problem) ]
                        , if List.isEmpty candidates then
                            text ""

                          else
                            div [ class "dg-processing-path" ]
                                (span [ class "dg-processing-location-label" ] [ text "Parent:" ] :: List.map useParent candidates)
                        ]


contextPicker : Model -> Picker.Config String Msg
contextPicker _ =
    Picker.config
        { placeholder = "Search or name a context…"
        , label = identity
        , hint = always Nothing
        , tag = ContextPicker
        }


modePicker : Picker.Config String Msg
modePicker =
    Picker.config
        { placeholder = "Search or name a mode…"
        , label = identity
        , hint = always Nothing
        , tag = ModePicker
        }


projectSuggestions : Model -> List Project
projectSuggestions model =
    if String.isEmpty (Picker.query model.project) then
        []

    else
        let
            known =
                Hierarchy.paths model.snapshot.projects
        in
        model.snapshot.projects
            |> List.map (\project -> ( project, Hierarchy.pathOf known project ))
            |> List.filter
                (\( project, path ) ->
                    Ui.matches model.project.query
                        [ project.title
                        , path.breadcrumb
                        , Maybe.withDefault "" path.area
                        ]
                )
            |> List.sortBy (Tuple.second >> .breadcrumb)
            |> List.take 8
            |> List.map Tuple.first


contextSuggestions : Model -> List String
contextSuggestions model =
    if String.isEmpty (Picker.query model.context) then
        []

    else
        Data.contexts model.snapshot.actions
            |> List.filter (\candidate -> Ui.matches model.context.query [ candidate ])
            |> List.take 8


modeSuggestions : Model -> List String
modeSuggestions model =
    if String.isEmpty (Picker.query model.mode) then
        []

    else
        Data.modes model.snapshot.actions
            |> List.filter (\candidate -> Ui.matches model.mode.query [ candidate ])
            |> List.take 8



-- DISPOSITION


type alias Decision =
    { operation : Disposition, label : String, missing : List String }


{-| The Project field's next state. Typing “>” right after a Project, chosen or
highlighted in the list, completes its breadcrumb and starts a sub-project below it,
so the parent is always one that exists and only the new name is typed.
-}
pickProject : Picker.PickerMsg Project -> Model -> Picker Project
pickProject pickerMsg model =
    let
        plain =
            Picker.update pickerMsg (projectSuggestions model) (Hierarchy.breadcrumb model.snapshot.projects) model.project

        parent =
            case Picker.selection model.project of
                Just chosen ->
                    Just chosen

                Nothing ->
                    let
                        highlighted =
                            if model.project.open then
                                List.drop model.project.activeIndex (projectSuggestions model) |> List.head

                            else
                                Nothing
                    in
                    -- A row moved to with the arrows wins; otherwise a Project named exactly.
                    if model.project.activeIndex > 0 then
                        highlighted

                    else
                        case selectedProject model of
                            Just exact ->
                                Just exact

                            Nothing ->
                                highlighted
    in
    case ( pickerMsg, parent ) of
        ( Picker.Typed typed, Just found ) ->
            if typed == model.project.query ++ ">" then
                let
                    started =
                        Picker.init (Hierarchy.breadcrumb model.snapshot.projects found ++ Hierarchy.separator) Nothing
                in
                { started | open = True }

            else
                plain

        _ ->
            plain


{-| The single primary button, and what the form still has to say before it can be pressed.
-}
disposition : Model -> Decision
disposition model =
    let
        action =
            String.trim model.nextAction

        context =
            Picker.query model.context

        project =
            selectedProject model

        path =
            Hierarchy.typedPath model.project.query model.snapshot.projects

        projectName =
            case ( project, path ) of
                ( Just found, _ ) ->
                    found.title

                ( Nothing, Hierarchy.Plain typed ) ->
                    typed

                ( Nothing, Hierarchy.Under _ leaf ) ->
                    leaf

                ( Nothing, Hierarchy.NoParent _ ) ->
                    Picker.query model.project

        -- A path that names no parent is never created (the field says why).
        pathMissing =
            if project /= Nothing || Hierarchy.typedPathProblem path == Nothing then
                []

            else
                [ "a parent Project that exists" ]

        newProjectKind =
            case path of
                Hierarchy.Under _ _ ->
                    "sub-project"

                _ ->
                    "Project"

        -- The Action as the outcome names it: its kind, then its text once typed.
        namedAction =
            if String.isEmpty action then
                actionLabel model.actionStatus

            else
                actionLabel model.actionStatus ++ " " ++ quoted action

        actionSuffix =
            if String.isEmpty action then
                ""

            else
                " + " ++ namedAction

        -- Parked without a name, a Project is called after the Item: fine for a note, but a
        -- recording or picture only has a file name.
        parkMissing =
            if String.isEmpty projectName && not (Maybe.map isNote (currentItem model) |> Maybe.withDefault True) then
                "a Project name" :: optionalMissing

            else
                optionalMissing

        -- An Action may be left out here, but not half filled in.
        optionalMissing =
            pathMissing
                ++ (if String.isEmpty action then
                        []

                    else
                        actionMissing model
                   )
    in
    if model.backlog then
        { operation = ParkAsBacklog
        , label =
            (case project of
                Just found ->
                    "Move " ++ quoted found.title ++ " to Backlog"

                Nothing ->
                    "Create Backlog Project" ++ namedProject projectName
            )
                ++ actionSuffix
        , missing = parkMissing
        }

    else if model.someday then
        { operation = ParkAsSomeday
        , label =
            (case project of
                Just found ->
                    "Move " ++ quoted found.title ++ " to Someday/Maybe"

                Nothing ->
                    "Create Someday/Maybe Project" ++ namedProject projectName
            )
                ++ actionSuffix
        , missing = parkMissing
        }

    else if model.fileOriginal then
        { operation = FileAsReference
        , label =
            (if String.isEmpty projectName then
                "File as General Reference"

             else
                "File with " ++ quoted projectName
            )
                ++ actionSuffix
        , missing = optionalMissing
        }

    else
        { operation = CreateNextAction
        , label =
            if String.isEmpty projectName then
                "Create " ++ namedAction

            else if project /= Nothing then
                "Create " ++ namedAction ++ " in " ++ quoted projectName

            else
                "Create " ++ newProjectKind ++ " " ++ quoted projectName ++ " + " ++ namedAction
        , missing =
            (if String.isEmpty action then
                [ "an Action" ]

             else
                []
            )
                ++ actionMissing model
                ++ pathMissing
        }


{-| “a, b and c”.
-}
spokenList : List String -> String
spokenList names =
    case List.reverse names of
        last :: (_ :: _) as rest ->
            String.join ", " (List.reverse (List.drop 1 rest)) ++ " and " ++ last

        _ ->
            String.concat names


quoted : String -> String
quoted name =
    "“" ++ name ++ "”"


namedProject : String -> String
namedProject name =
    if String.isEmpty name then
        ""

    else
        " " ++ quoted name


actionLabel : ActionStatus -> String
actionLabel status =
    case status of
        ActionStatus.Waiting ->
            "Waiting Action"

        ActionStatus.Scheduled ->
            "Calendar Action"

        _ ->
            "Next Action"


{-| What an Action of the chosen status lacks besides its text.
-}
actionMissing : Model -> List String
actionMissing model =
    let
        context =
            if ActionStatus.requiresContext model.actionStatus && String.isEmpty (Picker.query model.context) then
                [ "a context" ]

            else
                []

        schedule =
            if model.actionStatus /= ActionStatus.Scheduled then
                []

            else if model.schedule.allDay then
                missingUnless (String.length model.schedule.start == 10) "a date"

            else
                missingUnless (String.length model.schedule.start >= 16) "a date and time"
                    ++ missingUnless
                        (String.toInt (String.trim model.schedule.duration)
                            |> Maybe.map (\minutes -> minutes > 0)
                            |> Maybe.withDefault False
                        )
                        "a duration"

        missingUnless given name =
            if given then
                []

            else
                [ name ]
    in
    context ++ schedule


processingInput : Model -> Command.InboxInput
processingInput model =
    { projectId = Maybe.map .id (Picker.selection model.project)
    , projectTitle = Picker.query model.project
    , desiredOutcome = String.trim model.desiredOutcome
    , nextAction = String.trim model.nextAction
    , status = model.actionStatus
    , context =
        if model.actionStatus == ActionStatus.Waiting then
            ""

        else
            Picker.query model.context
    , mode =
        if model.actionStatus == ActionStatus.Waiting then
            ""

        else
            String.trim (Picker.query model.mode)
    , waitingSince = model.waitingSince
    , followUp = model.followUp
    , energy =
        if model.actionStatus == ActionStatus.Waiting then
            Nothing

        else
            model.energy
    , estimate =
        if model.actionStatus == ActionStatus.Waiting then
            Nothing

        else
            model.estimate
    , schedule = processingSchedule model
    , fileOriginal = model.fileOriginal
    }


processingSchedule : Model -> Maybe ScheduleInput
processingSchedule model =
    if model.actionStatus /= ActionStatus.Scheduled || String.isEmpty (String.trim model.nextAction) then
        Nothing

    else if model.schedule.allDay then
        Just (AllDayOn model.schedule.start)

    else
        String.toInt (String.trim model.schedule.duration)
            |> Maybe.map (TimedAt (String.left 16 model.schedule.start))


{-| The chosen Project, or the one an exactly typed title or breadcrumb names.
-}
selectedProject : Model -> Maybe Project
selectedProject model =
    case Picker.selection model.project of
        Just project ->
            Just project

        Nothing ->
            let
                typed =
                    String.toLower (Picker.query model.project)
            in
            if String.isEmpty typed then
                Nothing

            else
                model.snapshot.projects
                    |> List.filter
                        (\project ->
                            String.toLower project.title
                                == typed
                                || String.toLower (Hierarchy.breadcrumb model.snapshot.projects project)
                                == typed
                        )
                    |> List.head


fileOriginalHint : Model -> InboxItem -> String
fileOriginalHint model item =
    let
        -- Reference filed with a Project is its support material; without one it is General Reference.
        destination =
            case ( String.trim (Picker.query model.project), model.someday || model.backlog ) of
                ( "", True ) ->
                    -- Parking without a Project names a new one after this Item.
                    "Files it with the new Project's support material"

                ( "", False ) ->
                    "Files it in General Reference"

                ( name, _ ) ->
                    "Files it with " ++ name ++ "'s support material"

        capture =
            captureName item
    in
    if model.someday || model.backlog then
        destination ++ ". Otherwise the " ++ capture ++ " goes to Obsidian's trash once the Project exists."

    else if isNote item then
        destination ++ " and creates a separate Action. Otherwise the note itself becomes the Action."

    else
        destination ++ ". Otherwise the " ++ capture ++ " goes to Obsidian's trash once processed."



-- QUERIES


currentItem : Model -> Maybe InboxItem
currentItem model =
    let
        items =
            sortedItems model.snapshot.inboxItems

        count =
            List.length items
    in
    if count == 0 then
        Nothing

    else
        List.drop (modBy count model.cursor) items |> List.head


{-| Oldest first, in the list and while processing: by day, then by the time of day it was
captured. An Item whose time isn't known comes first on its day; the id only breaks ties
within the same minute (new Items' ids grow with time).
-}
sortedItems : List InboxItem -> List InboxItem
sortedItems =
    List.sortBy (\item -> ( item.created, item.createdTime, item.id ))


indexOf : InboxItemId -> List InboxItem -> Maybe Int
indexOf wanted items =
    items
        |> List.indexedMap Tuple.pair
        |> List.filter (\( _, item ) -> item.id == wanted)
        |> List.head
        |> Maybe.map Tuple.first


{-| The image formats Obsidian's window can show, as `src/ui/image-input.ts` lists them.
-}
isImage : String -> Bool
isImage extension =
    List.member (String.toLower extension)
        [ "avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp" ]


{-| Whether an Item is a note; the others are files of their own (recordings, pictures, attachments).
-}
isNote : InboxItem -> Bool
isNote item =
    item.file.extension == "md"


captureName : InboxItem -> String
captureName item =
    if isNote item then
        "note"

    else if isAudio item.file.extension then
        "recording"

    else
        "file"


isAudio : String -> Bool
isAudio extension =
    List.member (String.toLower extension)
        [ "3gp", "aac", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav", "webm" ]



-- DECODING


flagsDecoder : Decoder Flags
flagsDecoder =
    Decode.map6 Flags
        (Decode.field "snapshot" Data.snapshotDecoder)
        (Decode.field "initialProcessing" Decode.bool)
        (Decode.oneOf [ Decode.field "projectIssues" Decode.int, Decode.succeed 0 ])
        (Decode.oneOf [ Decode.field "mac" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.field "partner" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.field "transcribe" Decode.bool, Decode.succeed False ])


adviceDecoder : Decoder Advice
adviceDecoder =
    Decode.map5 Advice
        (Decode.field "actionable" Decode.string)
        (Decode.maybe (Decode.field "nonActionable" Decode.string))
        (Decode.field "summary" Decode.string)
        (Decode.field "suggestions" (Decode.list suggestionDecoder))
        (Decode.maybe (Decode.field "check" checkDecoder))


suggestionDecoder : Decoder Suggestion
suggestionDecoder =
    Decode.map7 Suggestion
        (Decode.field "action" Decode.string)
        (Decode.maybe (Decode.field "project" Decode.string))
        (Decode.field "newProject" Decode.bool)
        (Decode.maybe (Decode.field "desiredOutcome" Decode.string))
        (Decode.maybe (Decode.field "context" Decode.string))
        (Decode.maybe (Decode.field "mode" Decode.string))
        (Decode.field "why" Decode.string)


checkDecoder : Decoder Check
checkDecoder =
    Decode.map3 Check
        (Decode.field "verdict" Decode.string)
        (Decode.field "note" Decode.string)
        (Decode.maybe (Decode.field "better" Decode.string))


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "snapshot" ->
                        Decode.map SnapshotEvent (Decode.field "snapshot" Data.snapshotDecoder)

                    "start-processing" ->
                        Decode.map StartProcessingEvent (Decode.maybe (Decode.field "itemId" Decode.string))

                    "project-issues" ->
                        Decode.map ProjectIssuesEvent (Decode.field "count" Decode.int)

                    "partner-available" ->
                        Decode.map PartnerAvailableEvent (Decode.field "available" Decode.bool)

                    "transcribe-available" ->
                        Decode.map TranscribeAvailableEvent (Decode.field "available" Decode.bool)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )
