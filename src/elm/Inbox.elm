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
import Gtd.PhotoText as PhotoText exposing (PhotoText)
import Gtd.ProjectStatus as ProjectStatus
import Gtd.Suggest as Suggest
import Gtd.Ui as Ui
import Kit.Date as Date
import Kit.Host as Host exposing (Requests)
import Kit.Picker as Picker exposing (Picker)
import Kit.Ui as Ui exposing (Key(..))
import Html exposing (Html, article, audio, button, div, h3, h4, img, input, label, li, node, option, p, section, select, small, span, strong, text, textarea, ul)
import Html.Attributes exposing (alt, attribute, checked, class, classList, controls, for, id, placeholder, preload, selected, src, style, tabindex, type_, value)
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
    | Working InboxItemId
      -- Several Items deleted at once.
    | TrashMany (List InboxItemId)
      -- Several Items processed at once, with what was typed for them, to bring back if it fails.
    | ProcessMany (List InboxItemId) Form
    | LoadOutcome ProjectId
      -- The partner's advice on an Item, for the partner switched on with that generation.
    | PartnerReply InboxItemId Int
      -- A recording's transcript.
    | Transcribe InboxItemId
      -- The text in a photo.
    | ReadPhoto InboxItemId


type alias ScheduleFields =
    { date : String, time : String, duration : String }


{-| What an Item is, chosen first: the form then asks only for what that needs.
-}
type Outcome
    = NextAction
    | WaitingFor
    | OnCalendar
    | DidIt
    | SomedayMaybe
    | Backlog
    | Reference


outcomes : List Outcome
outcomes =
    [ NextAction, WaitingFor, OnCalendar, DidIt, SomedayMaybe, Backlog, Reference ]


outcomeName : Outcome -> String
outcomeName outcome =
    case outcome of
        NextAction ->
            "Next"

        WaitingFor ->
            "Waiting"

        OnCalendar ->
            "Calendar"

        DidIt ->
            "Did it"

        SomedayMaybe ->
            "Someday/Maybe"

        Backlog ->
            "Backlog"

        Reference ->
            "Reference"


{-| The status of the Action an outcome makes. A parked Project's first Action is a Next Action.
-}
outcomeStatus : Outcome -> ActionStatus
outcomeStatus outcome =
    case outcome of
        WaitingFor ->
            ActionStatus.Waiting

        OnCalendar ->
            ActionStatus.Scheduled

        DidIt ->
            ActionStatus.Done

        _ ->
            ActionStatus.Next


isParking : Outcome -> Bool
isParking outcome =
    outcome == SomedayMaybe || outcome == Backlog


{-| The decision being made, for one Item or for several made into one. It is kept while
another Item is looked at (`drafts`), so nothing typed is lost to a click in the list.
-}
type alias Form =
    { outcome : Outcome
    , project : Picker Project
    , context : Picker String
    , mode : Picker String
    , desiredOutcome : String

    -- The vision last loaded from the chosen Project, to tell it from text typed here.
    , loadedOutcome : Maybe { projectId : ProjectId, text : String }

    -- An existing Project's desired outcome is one line until it is edited.
    , outcomeOpen : Bool
    , nextAction : String

    -- The list under the Action, open while “@context” or “+Project” is typed into it.
    , tokenOpen : Bool
    , tokenIndex : Int
    , waitingSince : String
    , followUp : String
    , energy : Maybe Energy
    , estimate : Maybe Int
    , schedule : ScheduleFields
    , fileOriginal : Bool

    -- The fields rarely used are unfolded.
    , moreOpen : Bool
    }


{-| What one of several Items becomes when each is decided for itself.
-}
type Role
    = AsAction
    | AsIdea
    | AsNote
    | AsDeleted


type alias Row =
    { role : Maybe Role, action : String, context : Picker String }


emptyRow : Row
emptyRow =
    { role = Nothing, action = "", context = Picker.init "" Nothing }


emptyForm : Snapshot -> Form
emptyForm snapshot =
    { outcome = NextAction
    , project = Picker.init "" Nothing
    , context = Picker.init "" Nothing
    , mode = Picker.init "" Nothing
    , desiredOutcome = ""
    , loadedOutcome = Nothing
    , outcomeOpen = False
    , nextAction = ""
    , tokenOpen = False
    , tokenIndex = 0
    , waitingSince = snapshot.today
    , followUp = ""
    , energy = Nothing
    , estimate = Nothing
    , schedule = { date = "", time = "", duration = String.fromInt snapshot.settings.defaultDurationMinutes }
    , fileOriginal = False
    , moreOpen = False
    }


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

    -- A phone or tablet: focusing a field there opens the keyboard over the text to read.
    , touch : Bool
    , hostSnapshot : Snapshot
    , setAside : Dict InboxItemId String
    , search : String

    -- With room, the list and the decision are side by side. A narrow pane or a phone shows
    -- one of them: the decision while this is on (`styles.css` decides which it is).
    , processing : Bool
    , requested : Maybe InboxItemId
    , sessionTotal : Int
    , seconds : Int

    -- The two minutes run from the first thing typed, or from the start when it was asked for.
    , timing : Bool
    , startTimer : Bool
    , selected : Maybe InboxItemId

    -- Rows picked with ⌘-click, Shift-click or Space, or on a touch screen after “Select”.
    , checked : Set InboxItemId
    , picking : Bool

    -- Where a Shift-click range starts: the last row clicked or moved to. Not the
    -- selection, which focus moves to the clicked row before the click arrives.
    , anchor : Maybe InboxItemId

    -- What the form is for: an Item's id, or `severalKey`.
    , openKey : Maybe String
    , form : Form
    , drafts : Dict String Form

    -- Several Items: one decision for all of them, or one for each.
    , decideEach : Bool
    , rows : Dict InboxItemId Row

    -- The texts of the Items shown, and which were asked for.
    , bodies : Dict InboxItemId LoadedBody
    , bodiesRequested : Set InboxItemId
    , expanded : Set InboxItemId

    -- The Projects that sound like the Items shown, and what that was worked out from.
    , suggested : List ProjectId
    , suggestedFrom : List ( InboxItemId, Bool )

    -- The Project the last Item was filed into, since related Items often come together.
    , lastProject : Maybe String

    -- A long text is cut short on a narrow pane until it is asked for.
    , textOpen : Bool
    , requests : Requests Pending
    , error : Maybe String

    -- The processing partner: whether it can be asked here, and the one for the current Item.
    , partnerAvailable : Bool
    , partner : Maybe Partner
    , partnerGeneration : Int

    -- Recordings can be transcribed on this device; the transcripts made so far.
    , transcribeAvailable : Bool
    , transcripts : Dict InboxItemId Transcript

    -- Photos can be read on this device; the texts read so far, as corrected.
    , readsPhotos : Bool
    , photoTexts : Dict InboxItemId PhotoText

    -- The tab was closed: timers off (see `Host.isClosing`).
    , closed : Bool
    }


type Msg
    = GotHost Decode.Value
    | Tick Time.Posix
    | SearchChanged String
    | StartProcessing (Maybe InboxItemId)
    | ShowList
    | OutcomeChosen Outcome
    | OutcomeChord Outcome
    | OutcomeStep Int
    | ProjectPicker (Picker.PickerMsg Project)
    | ToggleProject Project
    | StartSubProject Project
    | ContextPicker (Picker.PickerMsg String)
    | ToggleContext String
    | ModePicker (Picker.PickerMsg String)
    | DesiredOutcomeChanged String
    | EditDesiredOutcome
    | NextActionChanged String
    | ActionKey Key
    | ActionLeft
    | TokenHovered Int
    | TokenChosen Token
    | UseTitleAsAction
    | UseTitleAsProject
    | WaitingSinceChanged String
    | FollowUpChanged String
    | ShowMore
    | EnergyChanged (Maybe Energy)
    | EstimateChanged (Maybe Int)
    | ScheduledDateChanged String
    | ScheduledTimeChanged String
    | ScheduledDurationChanged String
    | SetFileOriginal Bool
    | ToggleText
    | DecideEach Bool
    | ToggleExpanded InboxItemId
    | RoleChosen InboxItemId Role
    | RowActionChanged InboxItemId String
    | RowActionEntered InboxItemId
    | RowContextPicker InboxItemId (Picker.PickerMsg String)
    | DeleteItem InboxItemId
    | ReviewPullRequest InboxItemId
    | ReadNewsletter InboxItemId
    | CreateLinearProject InboxItemId
    | ProcessItem
    | RowKey InboxItemId Key
    | SelectRow InboxItemId
    | ClickRow InboxItemId ClickKind
    | ToggleChecked InboxItemId
    | StartPicking
    | ClearChecked
    | DeleteChecked
    | ProcessorChord Chord
    | ActionEntered
    | EnteredBefore String
    | StepItem Int
    | UseTitleChord Bool
    | Focused
    | StartPartner
    | AskPartnerAgain
    | StopPartner
    | UseSuggestion Suggestion
    | UseBetterAction String
    | TranscribeItem InboxItemId
    | ReadPhotoText InboxItemId
    | PhotoTextChanged InboxItemId String
    | Send Pending Command


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init >> settle
        , update = \msg model -> update msg model |> settle
        , subscriptions = subscriptions
        , view = view
        }


type alias Flags =
    { snapshot : Snapshot, initialProcessing : Bool, projectIssues : Int, mac : Bool, partner : Bool, transcribe : Bool, readsPhotos : Bool, touch : Bool }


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
                                , touch = flags.touch
                                , partnerAvailable = flags.partner
                                , transcribeAvailable = flags.transcribe
                                , readsPhotos = flags.readsPhotos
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
    , touch = False
    , setAside = Dict.empty
    , search = ""
    , processing = False
    , requested = Nothing
    , sessionTotal = List.length snapshot.inboxItems
    , seconds = decisionSeconds
    , timing = False
    , startTimer = False
    , selected = Nothing
    , checked = Set.empty
    , picking = False
    , anchor = Nothing
    , openKey = Nothing
    , form = emptyForm snapshot
    , drafts = Dict.empty
    , decideEach = False
    , rows = Dict.empty
    , bodies = Dict.empty
    , bodiesRequested = Set.empty
    , expanded = Set.empty
    , suggested = []
    , suggestedFrom = []
    , lastProject = Nothing
    , textOpen = False
    , requests = Host.noRequests
    , error = Nothing
    , partnerAvailable = False
    , partner = Nothing
    , partnerGeneration = 0
    , transcribeAvailable = False
    , transcripts = Dict.empty
    , readsPhotos = False
    , photoTexts = Dict.empty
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
        , if model.timing && model.seconds > 0 && currentItem model /= Nothing then
            Time.every 1000 Tick

          else
            Sub.none
        ]


{-| After every message: when another Item (or several) is shown than before, its form is
opened and the one left is kept as a draft; then the texts still missing are asked for.
-}
settle : ( Model, Cmd Msg ) -> ( Model, Cmd Msg )
settle ( model, cmd ) =
    let
        key =
            shownKey model

        ( opened, scrollCmd ) =
            if key == model.openKey then
                ( { model | timing = model.timing || isTouched model model.form, startTimer = False }, Cmd.none )

            else
                openForm key model

        shown =
            shownItems opened

        missing =
            shown |> List.map .id |> List.filter (\id -> not (Set.member id opened.bodiesRequested))

        ( loading, loadCmds ) =
            List.foldl
                (\id ( current, cmds ) -> send (LoadBody id) (Command.ReadInboxBody id) current |> Tuple.mapSecond (\loadCmd -> loadCmd :: cmds))
                ( { opened | bodiesRequested = List.foldl Set.insert opened.bodiesRequested missing }, [] )
                missing
    in
    if model.closed then
        ( model, cmd )

    else
        ( withSuggestions shown loading, Cmd.batch (cmd :: scrollCmd :: loadCmds) )


openForm : Maybe String -> Model -> ( Model, Cmd Msg )
openForm key current =
    let
        -- The partner is for one Item: the next one starts without it.
        model =
            withoutPartner current

        drafts =
            case model.openKey of
                Just left ->
                    if isTouched model model.form then
                        Dict.insert left model.form model.drafts

                    else
                        Dict.remove left model.drafts

                Nothing ->
                    model.drafts

        form =
            key |> Maybe.andThen (\id -> Dict.get id drafts) |> Maybe.withDefault (emptyForm model.snapshot)
    in
    ( { model
        | openKey = key
        , drafts = drafts
        , form = form
        , seconds = decisionSeconds
        , timing = model.startTimer
        , startTimer = False
        , bodiesRequested = Set.empty
        , textOpen = False

        -- A search can run out of matches while processing: back to the list, which says so.
        , processing = model.processing && (key /= Nothing || List.isEmpty model.snapshot.inboxItems || model.requested /= Nothing)
      }
    , Cmd.batch [ scrollToTop textId, scrollToTop processorId ]
    )


{-| Whether anything was decided or typed; an open list alone is nothing yet.
-}
isTouched : Model -> Form -> Bool
isTouched model form =
    let
        closed picker =
            { picker | open = False, activeIndex = 0 }
    in
    { form | project = closed form.project, context = closed form.context, mode = closed form.mode, tokenOpen = False, tokenIndex = 0 }
        /= emptyForm model.snapshot


{-| The key the form for several Items is kept under. No Item's id has a space in front.
-}
severalKey : String
severalKey =
    " several"


{-| Two picked rows or more are decided together; one alone is just the Item it is.
-}
isSeveral : Model -> Bool
isSeveral model =
    Set.size model.checked > 1


shownKey : Model -> Maybe String
shownKey model =
    if isSeveral model then
        Just severalKey

    else
        currentItem model |> Maybe.map .id


shownItems : Model -> List InboxItem
shownItems model =
    if isSeveral model then
        pickedItems model

    else
        currentItem model |> Maybe.map List.singleton |> Maybe.withDefault []


pickedItems : Model -> List InboxItem
pickedItems model =
    sortedItems model.snapshot.inboxItems |> List.filter (\item -> Set.member item.id model.checked)


{-| Works the suggested Projects out again only when other Items or their texts are there:
comparing words with every Project is too much for every key press.
-}
withSuggestions : List InboxItem -> Model -> Model
withSuggestions shown model =
    let
        from =
            List.map (\item -> ( item.id, Dict.member item.id model.bodies )) shown

        text item =
            if isNote item then
                Dict.get item.id model.bodies |> Maybe.map .text |> Maybe.withDefault ""

            else
                ""
    in
    if from == model.suggestedFrom then
        model

    else
        { model
            | suggestedFrom = from
            , suggested =
                Suggest.projects 3
                    { title = shown |> List.map .title |> String.join " ", text = shown |> List.map text |> String.join " " }
                    model.snapshot.projects
        }


mapForm : (Form -> Form) -> Model -> Model
mapForm change model =
    { model | form = change model.form }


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
            ( withoutPartner { model | processing = False }, focusRow (currentItem model |> Maybe.map .id) )

        OutcomeChosen outcome ->
            chooseOutcome outcome model

        OutcomeStep step ->
            -- The arrows move among the outcomes as in any group of radio buttons.
            let
                index =
                    outcomes |> List.indexedMap Tuple.pair |> List.filter (\( _, outcome ) -> outcome == model.form.outcome) |> List.head |> Maybe.map Tuple.first |> Maybe.withDefault 0
            in
            case List.drop (modBy (List.length outcomes) (index + step)) outcomes of
                outcome :: _ ->
                    ( mapForm (\form -> { form | outcome = outcome, tokenOpen = False }) model, focus (outcomeId outcome) )

                [] ->
                    ( model, Cmd.none )

        OutcomeChord outcome ->
            if currentItem model == Nothing || (isSeveral model && model.decideEach) then
                ( model, Cmd.none )

            else
                chooseOutcome outcome { model | processing = True }

        ProjectPicker pickerMsg ->
            let
                form =
                    model.form

                picked =
                    pickProject pickerMsg model

                chosen =
                    Picker.selection picked |> Maybe.map .id

                -- A vision loaded from the Project before goes with it, unless it was edited here.
                untouched =
                    String.isEmpty (String.trim form.desiredOutcome)
                        || Maybe.map .text form.loadedOutcome == Just form.desiredOutcome

                next =
                    if untouched then
                        { model | form = { form | project = picked, desiredOutcome = "", loadedOutcome = Nothing, outcomeOpen = False } }

                    else
                        { model | form = { form | project = picked } }
            in
            if chosen == (Picker.selection form.project |> Maybe.map .id) then
                ( { model | form = { form | project = picked } }, Cmd.none )

            else
                case chosen of
                    Just projectId ->
                        send (LoadOutcome projectId) (Command.ReadDesiredOutcome projectId) next

                    Nothing ->
                        ( next, Cmd.none )

        ToggleProject project ->
            if Maybe.map .id (selectedProject model) == Just project.id then
                update (ProjectPicker (Picker.Typed "")) model
                    |> Tuple.mapFirst (mapForm (\form -> { form | project = Picker.init "" Nothing }))

            else
                update (ProjectPicker (Picker.Chose project)) model

        StartSubProject parent ->
            let
                ( next, cmd ) =
                    update (ProjectPicker (Picker.Typed (Hierarchy.breadcrumb model.snapshot.projects parent ++ Hierarchy.separator))) model
            in
            ( next, Cmd.batch [ cmd, focus projectInputId ] )

        ContextPicker pickerMsg ->
            let
                context =
                    updateContext pickerMsg (contextOffers model) model model.form.context
            in
            -- Chosen with Enter, the next field is the Project.
            ( mapForm (\form -> { form | context = context }) model
            , if chosenByKey pickerMsg model.form.context context then
                focus projectInputId

              else
                Cmd.none
            )

        ToggleContext context ->
            ( mapForm
                (\form ->
                    { form
                        | context =
                            if Picker.query form.context == context then
                                Picker.init "" Nothing

                            else
                                Picker.init context (Just context)
                    }
                )
                model
            , Cmd.none
            )

        ModePicker pickerMsg ->
            ( mapForm (\form -> { form | mode = Picker.update pickerMsg (modeSuggestions model) identity form.mode }) model, Cmd.none )

        DesiredOutcomeChanged desiredOutcome ->
            ( mapForm (\form -> { form | desiredOutcome = desiredOutcome }) model, Cmd.none )

        EditDesiredOutcome ->
            ( mapForm (\form -> { form | outcomeOpen = True }) model, focus desiredOutcomeId )

        NextActionChanged nextAction ->
            ( mapForm (typeAction model nextAction) model, Cmd.none )

        ActionKey key ->
            case ( key, tokenChoices model ) of
                ( ArrowDown, _ :: _ ) ->
                    ( moveToken 1 model, Cmd.none )

                ( ArrowUp, _ :: _ ) ->
                    ( moveToken -1 model, Cmd.none )

                ( Enter, choices ) ->
                    case List.drop model.form.tokenIndex choices |> List.head of
                        Just token ->
                            update (TokenChosen token) model

                        Nothing ->
                            ( model, Cmd.none )

                ( Escape, _ ) ->
                    ( mapForm (\form -> { form | tokenOpen = False }) model, Cmd.none )

                _ ->
                    ( model, Cmd.none )

        ActionLeft ->
            ( mapForm (\form -> { form | tokenOpen = False }) model, Cmd.none )

        TokenHovered index ->
            ( mapForm (\form -> { form | tokenIndex = index }) model, Cmd.none )

        TokenChosen token ->
            let
                -- What was typed for it goes from the Action: it is in its own field now.
                rest =
                    typedToken model.form.nextAction |> Maybe.map .before |> Maybe.withDefault model.form.nextAction

                shortened =
                    mapForm (\form -> { form | nextAction = rest, tokenOpen = False, tokenIndex = 0 }) model
            in
            case token of
                ContextToken context ->
                    ( mapForm (\form -> { form | context = Picker.init context (Just context) }) shortened, Cmd.none )

                ProjectToken project ->
                    update (ProjectPicker (Picker.Chose project)) shortened

        UseTitleAsAction ->
            case shownItems model of
                item :: _ ->
                    ( mapForm (\form -> { form | nextAction = titlePrefill item, tokenOpen = False }) model, focus nextActionId )

                [] ->
                    ( model, Cmd.none )

        UseTitleAsProject ->
            case shownItems model of
                item :: _ ->
                    ( mapForm (\form -> { form | project = Picker.init (titlePrefill item) Nothing }) model, focus projectInputId )

                [] ->
                    ( model, Cmd.none )

        WaitingSinceChanged waitingSince ->
            ( mapForm (\form -> { form | waitingSince = waitingSince }) model, Cmd.none )

        FollowUpChanged followUp ->
            ( mapForm (\form -> { form | followUp = followUp }) model, Cmd.none )

        ShowMore ->
            ( mapForm (\form -> { form | moreOpen = True }) model
            , focus
                (if isParking model.form.outcome then
                    nextActionId

                 else
                    modeId
                )
            )

        EnergyChanged energy ->
            ( mapForm (\form -> { form | energy = energy }) model, Cmd.none )

        EstimateChanged estimate ->
            ( mapForm (\form -> { form | estimate = estimate }) model, Cmd.none )

        ScheduledDateChanged date ->
            ( mapSchedule (\schedule -> { schedule | date = date }) model, Cmd.none )

        ScheduledTimeChanged time ->
            ( mapSchedule (\schedule -> { schedule | time = time }) model, Cmd.none )

        ScheduledDurationChanged duration ->
            ( mapSchedule (\schedule -> { schedule | duration = duration }) model, Cmd.none )

        SetFileOriginal fileOriginal ->
            ( mapForm (\form -> { form | fileOriginal = fileOriginal }) model, Cmd.none )

        ToggleText ->
            ( { model | textOpen = not model.textOpen }, Cmd.none )

        DecideEach each ->
            let
                next =
                    { model | decideEach = each }
            in
            ( next, focusForm next )

        ToggleExpanded itemId ->
            ( { model | expanded = toggleInSet itemId model.expanded }, Cmd.none )

        RoleChosen itemId role ->
            let
                current =
                    rowFor itemId model

                -- Choosing Action is the decision; the title is what there is to start its text from.
                title =
                    pickedItems model
                        |> List.filter (\item -> item.id == itemId && isNote item)
                        |> List.head
                        |> Maybe.map titlePrefill
                        |> Maybe.withDefault ""

                chosen =
                    if current.role == Just role then
                        { current | role = Nothing }

                    else if role == AsAction && String.isEmpty (String.trim current.action) then
                        { current | role = Just role, action = title }

                    else
                        { current | role = Just role }
            in
            ( { model | rows = Dict.insert itemId chosen model.rows }
            , if model.touch || chosen.role == Nothing then
                Cmd.none

              else if chosen.role == Just AsAction then
                focus (rowActionId itemId)

              else
                focusNextRow itemId model
            )

        RowActionChanged itemId action ->
            ( mapRow itemId (\row -> { row | action = action }) model, Cmd.none )

        RowActionEntered itemId ->
            ( model, focus (rowContextId itemId) )

        RowContextPicker itemId pickerMsg ->
            let
                before =
                    rowFor itemId model |> .context

                context =
                    updateContext pickerMsg (frequentContexts model) model before
            in
            ( mapRow itemId (\row -> { row | context = context }) model
            , if chosenByKey pickerMsg before context then
                focusNextRow itemId model

              else
                Cmd.none
            )

        ReviewPullRequest itemId ->
            sendForItem itemId (Command.ReviewPullRequest itemId) { model | startTimer = True }

        ReadNewsletter itemId ->
            sendForItem itemId (Command.ReadNewsletter itemId) { model | startTimer = True }

        CreateLinearProject itemId ->
            sendForItem itemId (Command.CreateLinearProject itemId) { model | startTimer = True }

        DeleteItem itemId ->
            let
                next =
                    { model | selected = neighbourRow itemId model, startTimer = True }
            in
            sendForItem itemId (Command.TrashInboxItem itemId) next
                |> Tuple.mapSecond (\cmd -> Cmd.batch [ cmd, revealSelected next, focusForm next ])

        SelectRow itemId ->
            ( { model | selected = Just itemId }, Cmd.none )

        ClickRow itemId kind ->
            if model.picking then
                update (ToggleChecked itemId) model

            else
                ( clickRow itemId kind model, Cmd.none )

        ToggleChecked itemId ->
            ( { model | checked = toggleInSet itemId model.checked, selected = Just itemId, anchor = Just itemId }, Cmd.none )

        StartPicking ->
            ( { model | picking = True }, Cmd.none )

        ClearChecked ->
            -- The bar goes with its button, so the focus moves back to the list.
            ( { model | checked = Set.empty, picking = False, processing = False }, focusRow (selectedItem model |> Maybe.map .id) )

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
                    if isSeveral model then
                        enterProcessing Nothing model

                    else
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
            case chord of
                ProcessChord ->
                    processFromKeys model

                DeleteChord ->
                    if isSeveral model then
                        deleteChecked model

                    else
                        case currentItem model of
                            Just item ->
                                update (DeleteItem item.id) model

                            Nothing ->
                                ( model, Cmd.none )

        ActionEntered ->
            -- Enter ends the Action and goes on to the next thing it needs.
            ( model
            , focus
                (case model.form.outcome of
                    OnCalendar ->
                        dateId

                    WaitingFor ->
                        projectInputId

                    DidIt ->
                        projectInputId

                    _ ->
                        contextInputId
                )
            )

        EnteredBefore fieldId ->
            ( model, focus fieldId )

        StepItem step ->
            if isSeveral model then
                ( model, Cmd.none )

            else
                case currentItem model |> Maybe.andThen (\item -> adjacentRow step item.id model) of
                    Just itemId ->
                        let
                            next =
                                { model | selected = Just itemId, anchor = Just itemId, checked = Set.empty }
                        in
                        ( next, Cmd.batch [ revealSelected next, focusForm next ] )

                    Nothing ->
                        ( model, Cmd.none )

        UseTitleChord forProject ->
            if isSeveral model || (forProject && not (List.all isNote (shownItems model))) then
                ( model, Cmd.none )

            else if forProject || model.form.outcome == Reference || (isParking model.form.outcome && String.isEmpty model.form.nextAction && not model.form.moreOpen) then
                update UseTitleAsProject model

            else
                update UseTitleAsAction model

        Focused ->
            ( model, Cmd.none )

        ProcessItem ->
            if isSeveral model then
                processSeveral model

            else
                case currentItem model of
                    Nothing ->
                        ( model, Cmd.none )

                    Just item ->
                        let
                            decision =
                                disposition model
                        in
                        if Set.member item.id (busyItems model) then
                            ( model, Cmd.none )

                        else if not (List.isEmpty decision.missing) then
                            -- ⌘↵ too early goes to what is still missing.
                            ( model, focus (missingFieldId model) )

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
            ( mapForm (\form -> { form | nextAction = action, tokenOpen = False }) model, focus nextActionId )

        ReadPhotoText itemId ->
            if Dict.get itemId model.photoTexts == Just PhotoText.Reading then
                ( model, Cmd.none )

            else
                send (ReadPhoto itemId)
                    (Command.ReadPhotoText itemId)
                    { model | photoTexts = Dict.insert itemId PhotoText.Reading model.photoTexts }

        PhotoTextChanged itemId words ->
            send IgnoreReply
                (Command.KeepPhotoText itemId words)
                { model | photoTexts = Dict.insert itemId (PhotoText.Known words) model.photoTexts }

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


mapSchedule : (ScheduleFields -> ScheduleFields) -> Model -> Model
mapSchedule change =
    mapForm (\form -> { form | schedule = change form.schedule })


rowFor : InboxItemId -> Model -> Row
rowFor itemId model =
    Dict.get itemId model.rows |> Maybe.withDefault emptyRow


mapRow : InboxItemId -> (Row -> Row) -> Model -> Model
mapRow itemId change model =
    { model | rows = Dict.insert itemId (change (rowFor itemId model)) model.rows }


{-| Chooses what the Item is and goes to the first thing that needs, except on a touch
screen, where the keyboard would cover what is still being read.
-}
chooseOutcome : Outcome -> Model -> ( Model, Cmd Msg )
chooseOutcome outcome model =
    let
        next =
            mapForm (\form -> { form | outcome = outcome, tokenOpen = False }) model
    in
    ( next, focusForm next )


{-| ⌘↵. A context or Project typed in full into the Action, but not chosen yet, counts. One
only begun is chosen as Enter would, and shown before anything is processed with it.
-}
processFromKeys : Model -> ( Model, Cmd Msg )
processFromKeys model =
    case ( typedToken model.form.nextAction, List.drop model.form.tokenIndex (tokenChoices model) ) of
        ( Just typed, token :: _ ) ->
            let
                ( chosen, cmd ) =
                    update (TokenChosen token) model
            in
            if String.toLower (tokenName model token) == String.toLower typed.query then
                update ProcessItem chosen |> Tuple.mapSecond (\processCmd -> Cmd.batch [ cmd, processCmd ])

            else
                ( chosen, cmd )

        _ ->
            update ProcessItem model



-- “@CONTEXT” AND “+PROJECT” IN THE ACTION


type Token
    = ContextToken String
    | ProjectToken Project


{-| What the text ends in: “@” or “+” at the start of a word, and what follows it. It may hold
spaces, as names do; a list with nothing to choose shows nothing, so other uses stay text. The
mark alone offers what the chips do, until a space follows it.
-}
typedToken : String -> Maybe { before : String, marker : String, query : String }
typedToken action =
    let
        startsToken index =
            (index == 0 || String.slice (index - 1) index action == " ")
                && String.slice (index + 1) (index + 2) action /= " "
    in
    (String.indexes "@" action ++ String.indexes "+" action)
        |> List.filter startsToken
        |> List.maximum
        |> Maybe.map
            (\index ->
                { before = String.left index action |> String.trimRight
                , marker = String.slice index (index + 1) action
                , query = String.dropLeft (index + 1) action |> String.trim
                }
            )


tokenChoices : Model -> List Token
tokenChoices model =
    if not model.form.tokenOpen then
        []

    else
        case typedToken model.form.nextAction of
            Just { marker, query } ->
                if marker == "+" then
                    (if String.isEmpty query then
                        offeredProjects model

                     else
                        projectsMatching query model |> List.take 6
                    )
                        |> List.map ProjectToken

                else if asksContext model.form.outcome then
                    (if String.isEmpty query then
                        frequentContexts model

                     else
                        contextsMatching query model |> List.take 6
                    )
                        |> List.map ContextToken

                else
                    []

            Nothing ->
                []


tokenName : Model -> Token -> String
tokenName model token =
    case token of
        ContextToken context ->
            context

        ProjectToken project ->
            Hierarchy.breadcrumb model.snapshot.projects project


moveToken : Int -> Model -> Model
moveToken direction model =
    let
        count =
            List.length (tokenChoices model)
    in
    mapForm (\form -> { form | tokenIndex = modBy (max 1 count) (form.tokenIndex + direction) }) model


{-| Typing the Action. A context typed in full and followed by a space needs no Enter, unless
a longer one starts the same way.
-}
typeAction : Model -> String -> Form -> Form
typeAction model action form =
    let
        typed =
            { form | nextAction = action, tokenOpen = True, tokenIndex = 0 }
    in
    case ( typedToken action, String.endsWith " " action && asksContext form.outcome ) of
        ( Just { before, marker, query }, True ) ->
            let
                begins =
                    Data.contexts model.snapshot.actions
                        |> List.filter (String.toLower >> String.startsWith (String.toLower query))
            in
            case ( marker, begins ) of
                ( "@", [ context ] ) ->
                    if String.toLower context == String.toLower query then
                        { typed | nextAction = before ++ " ", tokenOpen = False, context = Picker.init context (Just context) }

                    else
                        typed

                _ ->
                    typed

        _ ->
            typed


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
                { model | partner = Just { partner | asking = True, problem = Nothing, askedAction = model.form.nextAction } }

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
                Dict.get item.id model.bodies |> Maybe.map .text |> Maybe.withDefault ""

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
                    ( Picker.query model.form.project, not (String.isEmpty (Picker.query model.form.project)) )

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
                , ( "vision", Encode.string model.form.desiredOutcome )
                , ( "action", Encode.string model.form.nextAction )
                , ( "status", Encode.string (ActionStatus.key (outcomeStatus model.form.outcome)) )
                , ( "context", Encode.string (Picker.query model.form.context) )
                , ( "mode", Encode.string (Picker.query model.form.mode) )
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

        form =
            model.form

        filled =
            { form
                | nextAction = suggestion.action
                , tokenOpen = False

                -- A suggestion is an Action, so an outcome without one makes way.
                , outcome =
                    if form.outcome == Reference || isParking form.outcome then
                        NextAction

                    else
                        form.outcome
                , context =
                    case suggestion.context of
                        Just context ->
                            Picker.choose context context form.context

                        Nothing ->
                            form.context
                , mode =
                    case suggestion.mode of
                        Just mode ->
                            Picker.choose mode mode form.mode

                        Nothing ->
                            form.mode

                -- What it filled in is shown.
                , moreOpen = form.moreOpen || suggestion.mode /= Nothing
            }

        ( withProject, cmd ) =
            case ( existing, suggestion.project ) of
                ( Just project, _ ) ->
                    update (ProjectPicker (Picker.Chose project)) { model | form = filled }

                ( Nothing, Just name ) ->
                    ( { model | form = { filled
                        | project = Picker.init name Nothing
                        , desiredOutcome =
                            if String.isEmpty (String.trim filled.desiredOutcome) || Maybe.map .text filled.loadedOutcome == Just filled.desiredOutcome then
                                Maybe.withDefault "" suggestion.desiredOutcome

                            else
                                filled.desiredOutcome
                        , loadedOutcome = Nothing
                      } }
                    , Cmd.none
                    )

                ( Nothing, Nothing ) ->
                    ( { model | form = { filled
                        | project = Picker.init "" Nothing
                        , desiredOutcome =
                            if Maybe.map .text filled.loadedOutcome == Just filled.desiredOutcome then
                                ""

                            else
                                filled.desiredOutcome
                        , loadedOutcome = Nothing
                      } }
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
            -- On a narrow pane a tap opens the Item; with room it is shown anyway.
            { clicked | checked = Set.empty, anchor = Just itemId, processing = True }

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


{-| ⌫ on a row deletes every picked row when there are any, otherwise the row itself. The
focus stays in the list, on the row that takes the deleted one's place.
-}
deleteFromRow : InboxItemId -> Model -> ( Model, Cmd Msg )
deleteFromRow itemId model =
    if Set.isEmpty model.checked then
        let
            ( next, cmd ) =
                sendForItem itemId (Command.TrashInboxItem itemId) model
        in
        selectRow (neighbourRow itemId model) next |> Tuple.mapSecond (\focusCmd -> Cmd.batch [ cmd, focusCmd ])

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
                    , picking = False
                    , processing = False
                    , form = emptyForm sent.snapshot
                }
        in
        selectRow (neighbourOf ids model) moved |> Tuple.mapSecond (\focusCmd -> Cmd.batch [ sendCmd, focusCmd ])


{-| Goes to the decision: for this Item, or for the rows picked, or for the first Item.
-}
enterProcessing : Maybe InboxItemId -> Model -> ( Model, Cmd Msg )
enterProcessing maybeId model =
    let
        found =
            maybeId |> Maybe.andThen (\wanted -> List.filter (\item -> item.id == wanted) model.snapshot.inboxItems |> List.head)

        listed =
            found |> Maybe.map (\item -> List.member item (listedItems model)) |> Maybe.withDefault True

        next =
            { model
                | processing = True
                , requested =
                    -- A named Item written a moment ago may not be indexed yet, so the
                    -- request outlives this snapshot rather than silently landing on another Item.
                    if found == Nothing then
                        maybeId

                    else
                        Nothing
                , selected =
                    case found of
                        Just item ->
                            Just item.id

                        Nothing ->
                            model.selected
                , checked =
                    if maybeId == Nothing then
                        model.checked

                    else
                        Set.empty
                , search =
                    if listed then
                        model.search

                    else
                        ""
                , timing = True
                , startTimer = True
                , sessionTotal = max model.sessionTotal (List.length model.snapshot.inboxItems)
            }
    in
    ( next, Cmd.batch [ revealSelected next, focusForm next ] )


{-| Focuses the first field of the form, then shows the Item from its top: focusing scrolls
the field into view, and on a narrow pane the text is above it.
-}
focusForm : Model -> Cmd Msg
focusForm model =
    if model.touch then
        Cmd.none

    else
        Browser.Dom.focus (firstFieldId model)
            |> Task.onError (\_ -> Task.succeed ())
            |> Task.andThen (\_ -> Browser.Dom.setViewportOf processorId 0 0)
            |> Task.attempt (\_ -> Focused)


firstFieldId : Model -> String
firstFieldId model =
    if (isSeveral model && model.decideEach) || model.form.outcome == Reference || isParking model.form.outcome then
        projectInputId

    else
        nextActionId


scrollToTop : String -> Cmd Msg
scrollToTop domId =
    Browser.Dom.setViewportOf domId 0 0 |> Task.attempt (\_ -> Focused)


{-| Where ⌘↵ goes while something is missing, in the order the form asks for it.
-}
missingFieldId : Model -> String
missingFieldId model =
    let
        form =
            model.form

        undecided item =
            let
                row =
                    rowFor item.id model
            in
            case row.role of
                Nothing ->
                    Just (rowRolesId item.id)

                Just AsAction ->
                    if String.isEmpty (String.trim row.action) then
                        Just (rowActionId item.id)

                    else if String.isEmpty (Picker.query row.context) then
                        Just (rowContextId item.id)

                    else
                        Nothing

                Just _ ->
                    Nothing
    in
    if isSeveral model && model.decideEach then
        pickedItems model |> List.filterMap undecided |> List.head |> Maybe.withDefault projectInputId

    else if not (List.isEmpty (projectPathMissing model)) then
        projectInputId

    else if form.outcome == Reference || isParking form.outcome then
        if String.isEmpty form.nextAction then
            projectInputId

        else
            contextInputId

    else if String.isEmpty (actionText model) then
        nextActionId

    else if form.outcome == OnCalendar && String.isEmpty form.schedule.date then
        dateId

    else if form.outcome == OnCalendar && not (List.isEmpty (scheduleMissing model)) then
        durationId

    else
        contextInputId


{-| The next of several Items to decide; after the last, the first still undecided, or
nothing left to do but ⌘↵.
-}
focusNextRow : InboxItemId -> Model -> Cmd Msg
focusNextRow itemId model =
    let
        ids =
            pickedItems model |> List.map .id

        after =
            List.drop (Maybe.withDefault 0 (indexOfId itemId ids) + 1) ids

        undecided id =
            id /= itemId && (rowFor id model).role == Nothing
    in
    case List.filter undecided (after ++ ids) of
        next :: _ ->
            focus (rowRolesId next)

        [] ->
            focus (rowRolesId itemId)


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
Escape goes back to the list; in a field with an open list it only closes that.
-}
onProcessorKey : Html.Attribute Msg
onProcessorKey =
    Html.Events.custom "keydown"
        (Decode.map4
            (\key modifier shift expanded ->
                if modifier && shift && key == "Backspace" then
                    Decode.succeed { message = ProcessorChord DeleteChord, stopPropagation = True, preventDefault = True }

                else if key == "Escape" && expanded /= Just "true" then
                    Decode.succeed { message = ShowList, stopPropagation = False, preventDefault = False }

                else
                    Decode.fail "not a processor shortcut"
            )
            (Decode.field "key" Decode.string)
            (Decode.map2 (||) (Decode.field "metaKey" Decode.bool) (Decode.field "ctrlKey" Decode.bool))
            (Decode.field "shiftKey" Decode.bool)
            (Decode.oneOf [ Decode.at [ "target", "ariaExpanded" ] (Decode.nullable Decode.string), Decode.succeed Nothing ])
            |> Decode.andThen identity
        )


{-| The keys with ⌥: 1 to 7 say what the Item is, T fills in its title, ↑ and ↓ go to the next
Item without leaving the form, A and D say how several Items are decided. Read by the key's place
(`code`), since on a Mac ⌥ with a letter or digit types another character.
-}
onAltKey : Model -> Html.Attribute Msg
onAltKey model =
    let
        message code target =
            if String.startsWith "Digit" code then
                String.dropLeft 5 code
                    |> String.toInt
                    |> Maybe.andThen
                        (\digit ->
                            if digit > 0 then
                                List.drop (digit - 1) outcomes |> List.head

                            else
                                Nothing
                        )
                    |> Maybe.map OutcomeChord

            else
                case ( code, isSeveral model ) of
                    ( "KeyT", False ) ->
                        Just (UseTitleChord (target.id == projectInputId))

                    ( "KeyA", True ) ->
                        Just (DecideEach False)

                    ( "KeyD", True ) ->
                        Just (DecideEach True)

                    ( "ArrowDown", False ) ->
                        stepUnlessTextarea target 1

                    ( "ArrowUp", False ) ->
                        stepUnlessTextarea target -1

                    _ ->
                        Nothing

        -- There ⌥ with an arrow moves by a paragraph.
        stepUnlessTextarea target step =
            if target.tag == "TEXTAREA" then
                Nothing

            else
                Just (StepItem step)
    in
    Html.Events.custom "keydown"
        (Decode.map5 (\alt meta ctrl shift found -> ( alt && not (meta || ctrl || shift), found ))
            (Decode.field "altKey" Decode.bool)
            (Decode.field "metaKey" Decode.bool)
            (Decode.field "ctrlKey" Decode.bool)
            (Decode.field "shiftKey" Decode.bool)
            (Decode.map3 (\code tag targetId -> message code { tag = tag, id = targetId })
                (Decode.oneOf [ Decode.field "code" Decode.string, Decode.succeed "" ])
                (Decode.oneOf [ Decode.at [ "target", "tagName" ] Decode.string, Decode.succeed "" ])
                (Decode.oneOf [ Decode.at [ "target", "id" ] Decode.string, Decode.succeed "" ])
            )
            |> Decode.andThen
                (\found ->
                    case found of
                        ( True, Just chosen ) ->
                            Decode.succeed { message = chosen, stopPropagation = True, preventDefault = True }

                        _ ->
                            Decode.fail "not a shortcut here"
                )
        )


onOutcomeArrow : Html.Attribute Msg
onOutcomeArrow =
    Html.Events.preventDefaultOn "keydown"
        (Decode.map2 Tuple.pair (Decode.field "key" Decode.string) (Decode.field "altKey" Decode.bool)
            |> Decode.andThen
                (\pressed ->
                    case pressed of
                        ( "ArrowRight", False ) ->
                            Decode.succeed ( OutcomeStep 1, True )

                        ( "ArrowLeft", False ) ->
                            Decode.succeed ( OutcomeStep -1, True )

                        _ ->
                            Decode.fail "not an arrow"
                )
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


desiredOutcomeId : String
desiredOutcomeId =
    "dg-inbox-desired-outcome"


contextInputId : String
contextInputId =
    "dg-inbox-context"


dateId : String
dateId =
    "dg-inbox-date"


timeId : String
timeId =
    "dg-inbox-time"


durationId : String
durationId =
    "dg-inbox-duration"


modeId : String
modeId =
    "dg-inbox-mode"


outcomeId : Outcome -> String
outcomeId outcome =
    "dg-inbox-outcome-" ++ String.replace " " "-" (String.toLower (outcomeName outcome))


rowRolesId : InboxItemId -> String
rowRolesId itemId =
    "dg-inbox-roles-" ++ itemId


rowContextId : InboxItemId -> String
rowContextId itemId =
    "dg-inbox-context-" ++ itemId


textId : String
textId =
    "dg-inbox-text"


rowActionId : InboxItemId -> String
rowActionId itemId =
    "dg-inbox-action-" ++ itemId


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


{-| Scrolls the list to the selected row without taking the focus from the form.
-}
revealSelected : Model -> Cmd Msg
revealSelected model =
    case model.selected of
        Nothing ->
            Cmd.none

        Just itemId ->
            Task.map3 revealRow
                (Browser.Dom.getElement (rowId itemId))
                (Browser.Dom.getElement listId)
                (Browser.Dom.getViewportOf listId)
                |> Task.andThen identity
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


{-| The Item shown beside the list: the selected row, or the first one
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
so a slow vault never holds up the Inbox. A failure brings the Item back, with what was
typed for it, which stays as a draft until then.
-}
processAndMoveOn : InboxItemId -> Command -> Model -> ( Model, Cmd Msg )
processAndMoveOn itemId command model =
    moveOn (Working itemId) [ itemId ] command { model | selected = neighbourRow itemId model }


processSeveral : Model -> ( Model, Cmd Msg )
processSeveral model =
    let
        items =
            pickedItems model

        ids =
            List.map .id items

        decision =
            if model.decideEach then
                eachDecision model

            else
                disposition model

        command =
            if model.decideEach then
                Command.ProcessInboxItems (projectOnly (processingInput model)) (List.filterMap (rowDecision model) items)

            else
                Command.CombineInboxItems ids decision.operation (processingInput model)

        next =
            { model
                | selected = neighbourOf ids model
                , checked = Set.empty
                , picking = False
                , form = emptyForm model.snapshot
            }
    in
    if List.any (\id -> Set.member id (busyItems model)) ids then
        ( model, Cmd.none )

    else if not (List.isEmpty decision.missing) then
        ( model, focus (missingFieldId model) )

    else
        moveOn (ProcessMany ids model.form) ids command { next | lastProject = filedInto model }


{-| Takes the Items off the list at once, sends the command and shows the next one.
-}
moveOn : Pending -> List InboxItemId -> Command -> Model -> ( Model, Cmd Msg )
moveOn pending ids command model =
    let
        ( sent, sendCmd ) =
            send pending command { model | lastProject = filedInto model }

        setAside =
            sent.hostSnapshot.inboxItems
                |> List.filter (\item -> List.member item.id ids)
                |> List.foldl (\item -> Dict.insert item.id item.file.path) sent.setAside

        moved =
            { sent | setAside = setAside, snapshot = withoutSetAside setAside sent.hostSnapshot, startTimer = True }
    in
    ( moved, Cmd.batch [ sendCmd, revealSelected moved, focusForm { moved | form = emptyForm moved.snapshot } ] )


{-| The Project this form files into, by the name it has or gets.
-}
filedInto : Model -> Maybe String
filedInto model =
    case ( selectedProject model, Picker.query model.form.project ) of
        ( Just project, _ ) ->
            Just (Hierarchy.breadcrumb model.snapshot.projects project)

        ( Nothing, "" ) ->
            model.lastProject

        ( Nothing, typed ) ->
            Just typed


{-| The row to show once these are gone: the first after the last of them, or else the last before.
-}
neighbourOf : List InboxItemId -> Model -> Maybe InboxItemId
neighbourOf ids model =
    let
        listed =
            listedItems model |> List.map .id |> List.indexedMap Tuple.pair

        lastIndex =
            listed |> List.filter (\( _, id ) -> List.member id ids) |> List.map Tuple.first |> List.maximum |> Maybe.withDefault -1

        remaining =
            List.filter (\( _, id ) -> not (List.member id ids)) listed
    in
    case List.filter (\( index, _ ) -> index > lastIndex) remaining of
        ( _, id ) :: _ ->
            Just id

        [] ->
            remaining |> List.reverse |> List.head |> Maybe.map Tuple.second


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

                    ProcessMany itemIds _ ->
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
    | FocusListEvent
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

                -- What is known of an Item outlasts its being set aside, in case that fails.
                known =
                    Set.fromList (List.map .id hostSnapshot.inboxItems)

                left =
                    List.length snapshot.inboxItems

                next =
                    { model
                        | snapshot = snapshot
                        , hostSnapshot = hostSnapshot
                        , setAside = setAside
                        , checked = Set.intersect present model.checked
                        , drafts = Dict.filter (\key _ -> key == severalKey || Set.member key known) model.drafts
                        , rows = Dict.filter (\key _ -> Set.member key known) model.rows
                        , bodies = Dict.filter (\key _ -> Set.member key known) model.bodies

                        -- An empty Inbox ends the session: what comes later starts a new count.
                        , sessionTotal =
                            if left == 0 then
                                0

                            else
                                max model.sessionTotal left
                    }

                arrived =
                    model.requested |> Maybe.andThen (\wanted -> List.filter (\item -> item.id == wanted) snapshot.inboxItems |> List.head)
            in
            case arrived of
                Just item ->
                    enterProcessing (Just item.id) next

                Nothing ->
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

        Ok FocusListEvent ->
            ( model
            , if model.touch then
                Cmd.none

              else
                focusRow (currentItem model |> Maybe.map .id)
            )

        Ok (StartProcessingEvent maybeId) ->
            -- Opening the processor again is a no-op, but naming an Item always moves to it.
            if model.processing && maybeId == Nothing then
                ( model, focusForm model )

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

                ( Err message, ProcessMany itemIds form ) ->
                    -- They come back picked, with what was typed for them, unless others were picked since.
                    let
                        setAside =
                            List.foldl Dict.remove next.setAside itemIds

                        restored =
                            { next
                                | error = Just ("Could not process the Inbox Items: " ++ message)
                                , setAside = setAside
                                , snapshot = withoutSetAside setAside next.hostSnapshot
                            }
                    in
                    if Set.isEmpty next.checked then
                        ( { restored | checked = Set.fromList itemIds, drafts = Dict.insert severalKey form restored.drafts }, Cmd.none )

                    else
                        ( restored, Cmd.none )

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

                ( result, ReadPhoto itemId ) ->
                    ( { next | photoTexts = Dict.insert itemId (PhotoText.received result) next.photoTexts }, Cmd.none )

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
                    let
                        body =
                            loadedBody itemId resultValue
                    in
                    ( { next
                        | bodies = Dict.insert itemId body next.bodies

                        -- Read in Decide before, or in another Inbox.
                        , photoTexts =
                            case PhotoText.known body.photoText of
                                Just words ->
                                    Dict.insert itemId words next.photoTexts

                                Nothing ->
                                    next.photoTexts
                      }
                    , Cmd.none
                    )

                ( Ok resultValue, LoadOutcome projectId ) ->
                    let
                        vision =
                            Decode.decodeValue Decode.string resultValue |> Result.withDefault ""

                        stillChosen =
                            (Picker.selection next.form.project |> Maybe.map .id) == Just projectId

                        -- Filled only while nothing was typed in the meantime.
                        free =
                            String.isEmpty (String.trim next.form.desiredOutcome)
                    in
                    if stillChosen && free && not (String.isEmpty (String.trim vision)) then
                        ( mapForm (\form -> { form | desiredOutcome = vision, loadedOutcome = Just { projectId = projectId, text = vision } }) next, Cmd.none )

                    else
                        ( next, Cmd.none )

                ( Ok _, Working itemId ) ->
                    -- Until now its draft was kept, in case the write failed.
                    ( { next | error = Nothing, drafts = Dict.remove itemId next.drafts }, Cmd.none )

                ( Ok _, _ ) ->
                    ( { next | error = Nothing }, Cmd.none )

        Err error ->
            ( { model | error = Just (Decode.errorToString error) }, Cmd.none )


{-| An Item's text as the host read it, the GitHub pull request it links, named like
`dragonglass#123`, which offers + Review while processing, where a newsletter
issue it links is from, which offers + Read, and the Linear issue it is, like `ENG-123`,
which offers + Project. `photoText` is what was read from a photo before.
-}
type alias LoadedBody =
    { itemId : InboxItemId, text : String, preview : String, pullRequest : Maybe String, newsletter : Maybe String, linearIssue : Maybe String, photoText : String }


loadedBody : InboxItemId -> Decode.Value -> LoadedBody
loadedBody itemId value =
    Decode.decodeValue
        (Decode.map6 (LoadedBody itemId)
            (Decode.field "text" Decode.string)
            (Decode.oneOf [ Decode.field "preview" Decode.string, Decode.field "text" (Decode.map (String.left 300) Decode.string) ])
            (Decode.field "pullRequest" (Decode.nullable Decode.string))
            (Decode.oneOf [ Decode.field "newsletter" (Decode.nullable Decode.string), Decode.succeed Nothing ])
            (Decode.oneOf [ Decode.field "linearIssue" (Decode.nullable Decode.string), Decode.succeed Nothing ])
            (Decode.oneOf [ Decode.field "photoText" Decode.string, Decode.succeed "" ])
        )
        value
        |> Result.withDefault { itemId = itemId, text = "", preview = "", pullRequest = Nothing, newsletter = Nothing, linearIssue = Nothing, photoText = "" }



-- VIEW


view : Model -> Html Msg
view model =
    div
        [ classList
            [ ( "dg-view dg-inbox-view", True )
            , ( "is-processing", model.processing && not (List.isEmpty model.snapshot.inboxItems) )
            , ( "is-picking", model.picking )
            ]
        , attribute "data-dg-decisions" (String.fromInt (List.length model.snapshot.inboxItems))
        ]
        [ toolbar model
        , Ui.issuesView (\path -> Send IgnoreReply (Command.OpenFile path)) model.snapshot.issues
        , Ui.maybeView model.error (\message -> div [ class "dg-panel dg-error" ] [ text message ])
        , if List.isEmpty model.snapshot.inboxItems then
            emptyInbox model

          else
            div [ class "dg-inbox-main", onAltKey model ]
                [ listPane model
                , processorView model
                ]
        , if model.processing then
            text ""

          else
            -- Within the thumb's reach; shown only on a phone.
            button [ class "mod-cta dg-fab", onClick (Send IgnoreReply Command.QuickCapture) ] (Ui.iconLabel "+" "Capture")
        ]


{-| The view's one bar. What belongs to only one side of a narrow pane (the way back, or the
search and Process) is hidden on the other by `styles.css`.
-}
toolbar : Model -> Html Msg
toolbar model =
    let
        left =
            List.length model.snapshot.inboxItems

        processed =
            max 0 (model.sessionTotal - left)
    in
    div [ class "dg-toolbar dg-one-bar dg-inbox-toolbar" ]
        [ button [ class "dg-inbox-back", onClick ShowList ] [ text "← Inbox" ]
        , input [ type_ "search", placeholder "Search Inbox", value model.search, onInput SearchChanged ] []
        , if left == 0 then
            text ""

          else if processed == 0 then
            span [ class "dg-inbox-progress" ] [ text (Ui.plural left "Item") ]

          else
            span [ class "dg-inbox-progress" ]
                [ text (String.fromInt processed ++ " / " ++ String.fromInt model.sessionTotal ++ " processed")
                , span [ class "dg-progress-track", attribute "aria-hidden" "true" ]
                    [ span [ style "width" (String.fromFloat (toFloat processed / toFloat model.sessionTotal * 100) ++ "%") ] [] ]
                ]
        , if model.projectIssues > 0 && left > 0 then
            -- Processing may give a stuck Project its next step; this shows which are.
            button [ class "dg-flat-button dg-inbox-project-issues", onClick (Send IgnoreReply Command.ShowProjectIssues) ]
                [ text ("⚑ " ++ Ui.plural model.projectIssues "Project issue") ]

          else
            text ""
        , span [ class "dg-bar-end dg-inbox-timer" ]
            [ if model.timing && left > 0 then
                span [ classList [ ( "is-overdue", model.seconds == 0 ) ] ] [ text (Ui.timer model.seconds) ]

              else
                text ""
            ]
        , if model.picking || left < 2 then
            text ""

          else
            button [ class "dg-inbox-select", onClick StartPicking ] [ text "Select" ]
        , button [ class "dg-inbox-process", Html.Attributes.disabled (left == 0), onClick (StartProcessing Nothing) ] [ text "Process" ]
        , button [ class "dg-bar-new", onClick (Send IgnoreReply Command.QuickCapture) ] [ text "Capture" ]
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


listPane : Model -> Html Msg
listPane model =
    let
        items =
            listedItems model

        shown =
            if isSeveral model then
                Nothing

            else
                currentItem model |> Maybe.map .id
    in
    div [ class "dg-inbox-side" ]
        [ -- Keyed, so a row's element stays with its Item: unkeyed, deleting an Item made
          -- the focused element show the Item after the selected one, and a click on it
          -- selected nothing, as the element already had focus.
          Html.Keyed.node "div"
            [ class "dg-inbox-list", id listId, attribute "role" "list" ]
            (if List.isEmpty items then
                [ ( "", Ui.emptyState Ui.Searching "No Inbox Items match this search" "Try other words, or clear the search." ) ]

             else
                List.map (\item -> ( item.id, inboxRow model shown item )) items
            )
        , if model.picking || not (Set.isEmpty model.checked) then
            batchBar model

          else
            text ""
        , shortcutLegend model
        ]


{-| The keys, below the list: those of the list while it has the focus, those of the decision
while that has it (`styles.css` shows one of the two). Touch screens don't show it.
-}
shortcutLegend : Model -> Html Msg
shortcutLegend model =
    let
        key ( keys, name ) =
            div [] [ Html.dt [] [ Html.kbd [ class "dg-shortcut" ] [ text keys ] ], Html.dd [] [ text name ] ]

        legend name =
            Html.dl [ class ("dg-inbox-legend is-" ++ name) ]

        processKeys =
            [ ( (shortcut model ProcessChord).label, "Process" ), ( (shortcut model DeleteChord).label
              , if isSeveral model then
                    "Delete all"

                else
                    "Delete"
              )
            , ( "Esc", "Back to the list" ) ]

        titleKey =
            ( altKey model "T", "Use title" )

        tokens =
            [ ( "@", "Context" ), ( "+", "Project" ) ]
    in
    if model.touch then
        text ""

    else
        div [ class "dg-inbox-legends" ]
            [ legend "list"
                (List.map key
                    [ ( "↑ ↓", "Move" )
                    , ( "↵", "Decide" )
                    , ( "Space", "Pick several" )
                    , ( "⌫", "Delete" )
                    , ( "O", "Open the file" )
                    ]
                )
            , legend "decision"
                (List.map key
                    (if not (isSeveral model) then
                        [ ( altKey model "1–7", "What it is" ), titleKey ]
                            ++ tokens
                            ++ [ ( altKey model "↑↓", "Other Item" ) ]
                            ++ processKeys

                     else if model.decideEach then
                        [ ( "A", "Action" ), ( "I", "Idea" ), ( "S / R", "Note" ), ( "D", "Delete it" ) ] ++ processKeys

                     else
                        ( altKey model "1–7", "What it is" ) :: tokens ++ processKeys
                    )
                )
            ]


{-| One line per Item, as in a mail client: a click or the arrow keys select it
to decide it beside the list, a double click opens the file.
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

        -- One stop for Tab, which then goes on to the decision; the arrows move among the rows.
        , tabindex
            (if (selectedItem model |> Maybe.map .id) == Just item.id then
                0

             else
                -1
            )
        , onRowKey item.id
        , Html.Events.on "focusin" (Decode.succeed (SelectRow item.id))
        , Html.Events.on "click" (Decode.map (ClickRow item.id) (clickKindDecoder model.mac))
        , Html.Events.on "dblclick" (Decode.succeed (Send IgnoreReply (Command.OpenFile item.file.path)))
        ]
        [ if isChecked then
            Ui.srOnly "Picked"

          else
            text ""
        , if model.picking then
            span [ class "dg-inbox-pick", attribute "aria-hidden" "true" ]
                [ text
                    (if isChecked then
                        "✓"

                     else
                        ""
                    )
                ]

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


{-| What can be done to the picked rows at once. Beside the list there is room for more, so
this shows only where the list stands alone.
-}
batchBar : Model -> Html Msg
batchBar model =
    let
        count =
            Set.size model.checked

        none =
            count == 0
    in
    div [ class "dg-inbox-batch-bar", attribute "role" "toolbar" ]
        [ span [ class "dg-batch-count" ]
            [ if none then
                text "Tap Items to pick"

              else
                -- The buttons say how many.
                text ""
            ]
        , button [ onClick ClearChecked ] [ text "Cancel" ]
        , button [ class "dg-batch-delete dg-quiet-danger", Html.Attributes.disabled none, onClick DeleteChecked ] [ text ("Delete " ++ String.fromInt count) ]
        , button [ class "mod-cta", Html.Attributes.disabled none, onClick (StartProcessing Nothing) ]
            [ text
                (if count > 1 then
                    "Process together"

                 else
                    "Process"
                )
            ]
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


{-| What is being decided: the text on top, the decision below it (or beside it, with room),
and what comes of it at the bottom, always in sight.
-}
processorView : Model -> Html Msg
processorView model =
    if isSeveral model then
        severalView model (pickedItems model)

    else
        case currentItem model of
            Just item ->
                processorFrame model
                    [ class "is-single" ]
                    [ itemText model item ]
                    [ partnerPanel model item
                    , decisionForm model [ item ]
                    ]
                    (actionBar model (disposition model) [ item ])

            Nothing ->
                text ""


processorFrame : Model -> List (Html.Attribute Msg) -> List (Html Msg) -> List (Html Msg) -> Html Msg -> Html Msg
processorFrame model attributes textSide decisionSide bar =
    div (id processorId :: class "dg-processor" :: onProcessorKey :: Ui.onModEnter (ProcessorChord ProcessChord) :: attributes)
        [ div [ id textId, classList [ ( "dg-processor-text", True ), ( "is-open", model.textOpen ) ] ] textSide
        , div [ class "dg-processor-decision" ] decisionSide
        , bar
        ]


severalView : Model -> List InboxItem -> Html Msg
severalView model items =
    let
        modeButton each name key =
            choiceButton (model.decideEach == each) (DecideEach each) [ attribute "aria-keyshortcuts" ("Alt+" ++ key) ] [ text name, keyHint (altKey model key) ]

        heading =
            div [ class "dg-processor-heading" ]
                [ div []
                    [ h3 [] [ text (String.fromInt (List.length items) ++ " Items picked") ]
                    , button [ class "dg-flat-button dg-inbox-unpick", onClick ClearChecked ] [ text "Unpick all" ]
                    ]
                , div [ class "dg-choices", attribute "role" "group" ]
                    [ modeButton False "Make one Action" "A"
                    , modeButton True "Decide for each" "D"
                    ]
                ]
    in
    if model.decideEach then
        processorFrame model
            [ class "is-each" ]
            [ heading ]
            [ Html.Keyed.node "div"
                [ class "dg-processing-fields" ]
                [ ( "project", projectField model items "Project for all" "Leave it empty for separate Actions." )
                , ( "outcome", desiredOutcomeField model )
                ]
            , Html.Keyed.node "div" [ class "dg-inbox-each" ] (List.map (\item -> ( item.id, eachRow model item )) items)
            ]
            (actionBar model (eachDecision model) items)

    else
        processorFrame model
            [ class "is-combined" ]
            [ heading
            , div [ class "dg-inbox-stack" ] (List.map (\item -> div [ class "dg-inbox-stacked" ] (foldedItem model item)) items)
            ]
            [ decisionForm model items ]
            (actionBar model (disposition model) items)


{-| One of several Items: its title and the start of its text, all of it after a click.
-}
foldedItem : Model -> InboxItem -> List (Html Msg)
foldedItem model item =
    let
        preview =
            Dict.get item.id model.bodies |> Maybe.map .preview |> Maybe.withDefault ""

        open =
            Set.member item.id model.expanded

        hasMore =
            not (isNote item) || not (String.isEmpty preview)
    in
    [ if hasMore then
        button
            [ class "dg-flat-button dg-inbox-stacked-title"
            , attribute "aria-expanded" (Ui.boolAttribute open)
            , onClick (ToggleExpanded item.id)
            ]
            [ span [ class "dg-inbox-stacked-mark", attribute "aria-hidden" "true" ]
                [ text
                    (if open then
                        "▾"

                     else
                        "▸"
                    )
                ]
            , text item.title
            ]

      else
        strong [ class "dg-inbox-stacked-title" ] [ text item.title ]
    , if open then
        itemBody model item

      else if isNote item && hasMore then
        p [ class "dg-inbox-stacked-start" ] [ text preview ]

      else
        text ""
    ]


eachRow : Model -> InboxItem -> Html Msg
eachRow model item =
    let
        row =
            rowFor item.id model

        hasProject =
            not (String.isEmpty (Picker.query model.form.project))

        roleButton ( role, name, key ) =
            choiceButton (row.role == Just role) (RoleChosen item.id role) [ tabindex -1 ] [ text name, Ui.srOnly (": " ++ item.title), keyHint (String.toUpper key) ]

        roles =
            [ Just ( AsAction, "Action", "a" )

            -- Ideas wait on the Project page to be organised, so they need a Project. A file is no idea.
            , if (hasProject && isNote item) || row.role == Just AsIdea then
                Just ( AsIdea, "Idea", "i" )

              else
                Nothing
            , if hasProject then
                Just ( AsNote, "Support note", "s" )

              else
                Just ( AsNote, "Reference", "r" )
            , Just ( AsDeleted, "Delete", "d" )
            ]
                |> List.filterMap identity
    in
    div [ classList [ ( "dg-inbox-each-item", True ), ( "is-undecided", row.role == Nothing ) ] ]
        [ div [ class "dg-inbox-each-heading" ]
            [ div [ class "dg-inbox-stacked" ] (foldedItem model item)
            , div
                [ class "dg-choices"
                , id (rowRolesId item.id)
                , tabindex 0
                , attribute "role" "group"
                , onRoleKey item.id (List.map (\( role, _, key ) -> ( key, role )) roles)
                ]
                (Ui.srOnly (item.title ++ ": A, I, S, R or D decides") :: List.map roleButton roles)
            ]
        , if row.role == Just AsAction then
            div [ class "dg-inbox-each-action" ]
                [ Ui.labelled ("Action for " ++ item.title)
                    (input [ type_ "text", id (rowActionId item.id), value row.action, placeholder "What is the next physical Action?", onInput (RowActionChanged item.id), onEnter (RowActionEntered item.id) ] [])
                , Picker.view (rowContextPicker item.id) (contextsFor (frequentContexts model) row.context model) row.context
                ]

          else
            text ""
        ]


{-| One letter decides an Item while its buttons have the focus.
-}
onRoleKey : InboxItemId -> List ( String, Role ) -> Html.Attribute Msg
onRoleKey itemId keys =
    Html.Events.preventDefaultOn "keydown"
        (Decode.map4 (\key meta ctrl alt -> ( String.toLower key, meta || ctrl || alt ))
            (Decode.field "key" Decode.string)
            (Decode.field "metaKey" Decode.bool)
            (Decode.field "ctrlKey" Decode.bool)
            (Decode.field "altKey" Decode.bool)
            |> Decode.andThen
                (\( key, held ) ->
                    case ( held, List.filter (\( letter, _ ) -> letter == key) keys ) of
                        ( False, ( _, role ) :: _ ) ->
                            Decode.succeed ( RoleChosen itemId role, True )

                        _ ->
                            Decode.fail "no decision"
                )
        )


onEnter : Msg -> Html.Attribute Msg
onEnter message =
    Html.Events.preventDefaultOn "keydown"
        (Decode.map3 (\key meta ctrl -> key == Enter && not (meta || ctrl))
            Ui.keyDecoder
            (Decode.field "metaKey" Decode.bool)
            (Decode.field "ctrlKey" Decode.bool)
            |> Decode.andThen
                (\pressed ->
                    if pressed then
                        Decode.succeed ( message, True )

                    else
                        Decode.fail "not Enter"
                )
        )


rowContextPicker : InboxItemId -> Picker.Config String Msg
rowContextPicker itemId =
    Picker.config
        { placeholder = "Context…"
        , label = identity
        , hint = always Nothing
        , tag = RowContextPicker itemId
        }
        |> Picker.withInputId (rowContextId itemId)


{-| A button that is one of a few to choose from; the chosen one is pressed.
-}
choiceButton : Bool -> Msg -> List (Html.Attribute Msg) -> List (Html Msg) -> Html Msg
choiceButton on message attributes label =
    button
        ([ type_ "button"
         , classList [ ( "dg-choice", True ), ( "is-on", on ) ]
         , attribute "aria-pressed" (Ui.boolAttribute on)
         , onClick message
         ]
            ++ attributes
        )
        label


{-| What comes of the decision in words, and the buttons that do it.
-}
actionBar : Model -> Decision -> List InboxItem -> Html Msg
actionBar model decision items =
    let
        busy =
            List.any (\item -> Set.member item.id (busyItems model)) items

        count =
            List.length items

        -- The one Item's text, once it has loaded.
        single =
            case items of
                [ item ] ->
                    Dict.get item.id model.bodies |> Maybe.map (Tuple.pair item)

                _ ->
                    Nothing

        linked name toCommand message =
            single
                |> Maybe.andThen (\( item, body ) -> toCommand body |> Maybe.map (Tuple.pair item))
                |> Maybe.map
                    (\( item, label ) ->
                        button [ Html.Attributes.disabled busy, onClick (message item.id) ] [ text (name ++ label) ]
                    )

        links =
            List.filterMap identity
                [ linked "+ Project " .linearIssue CreateLinearProject
                , linked "+ Review " .pullRequest ReviewPullRequest
                , linked "+ Read " .newsletter ReadNewsletter
                ]

        -- Its words go into the Action's note, or stay with the photo where there is none.
        hasPhotoText item =
            case Dict.get item.id model.photoTexts of
                Just (PhotoText.Known words) ->
                    not (String.isEmpty (String.trim words))

                _ ->
                    False

        trashed =
            -- What isn't a note has no text to keep.
            if model.form.outcome == Reference || model.form.fileOriginal || (keepsAll model && List.all hasPhotoText items) || (count > 1 && (model.decideEach || keepsAll model)) then
                []

            else
                List.filter (not << isNote) items

        -- A parked Project is named after its Item, which takes the title but not the text.
        losesText =
            case single of
                Just ( item, body ) ->
                    isNote item && isParking model.form.outcome && not model.form.fileOriginal && not (String.isEmpty (String.trim body.text))

                Nothing ->
                    False

        withCount label =
            if count > 1 then
                label ++ " " ++ String.fromInt count

            else
                label
    in
    section [ class "dg-processor-action" ]
        [ if List.isEmpty links then
            text ""

          else
            div [ class "dg-processor-links" ] links
        , p [ classList [ ( "dg-processor-outcome", True ), ( "is-ready", List.isEmpty decision.missing ) ], attribute "aria-live" "polite" ]
            [ strong [] [ text decision.label ]
            , if String.isEmpty decision.details then
                text ""

              else
                span [] [ text (" " ++ decision.details) ]
            , if List.isEmpty decision.missing then
                text ""

              else
                small [ class "dg-processor-missing" ] [ text ("Still needs " ++ spokenList decision.missing) ]
            , if losesText then
                small [] [ text "The note’s text then goes to the trash. Tick “Also keep” to keep it." ]

              else
                text ""
            , case trashed of
                [] ->
                    text ""

                [ item ] ->
                    small []
                        [ text
                            ("The "
                                ++ captureName item
                                ++ " then goes to the trash"
                                ++ (if hasPhotoText item then
                                        ", its text stays in the Action"

                                    else
                                        ""
                                   )
                                ++ ". Tick “Also keep” to keep it."
                            )
                        ]

                _ ->
                    small [] [ text (String.fromInt (List.length trashed) ++ " files then go to the trash. Tick “Also keep” to keep them.") ]
            , if model.timing && model.seconds == 0 then
                small [ class "dg-processor-overtime" ] [ text "Two minutes elapsed. Make the smallest clear decision and keep moving." ]

              else
                text ""
            ]
        , div [ class "dg-processor-buttons" ]
            [ withShortcut model
                DeleteChord
                (withCount "Delete")
                [ class "dg-processor-delete"
                , Html.Attributes.disabled busy
                , onClick (ProcessorChord DeleteChord)
                ]
            , withShortcut model
                ProcessChord
                (if count > 1 then
                    withCount "Process" ++ " Items"

                 else
                    "Process"
                )
                [ class "mod-cta"
                , Html.Attributes.disabled (not (List.isEmpty decision.missing) || busy)
                , onClick ProcessItem
                ]
            ]
        ]


{-| The processing partner's advice on this Item, once it was asked.
-}
partnerPanel : Model -> InboxItem -> Html Msg
partnerPanel model item =
    case partnerFor model item of
        Just partner ->
            partnerView partner

        Nothing ->
            text ""


partnerButton : Model -> InboxItem -> Html Msg
partnerButton model item =
    if model.partnerAvailable && partnerFor model item == Nothing then
        -- Asked before the Item's text has loaded, the partner would see only its title.
        button [ Html.Attributes.disabled (not (Dict.member item.id model.bodies)), onClick StartPartner ]
            [ text "Ask partner", Ui.srOnly " about this Item" ]

    else
        text ""


{-| A partner for another Item is on its way out.
-}
partnerFor : Model -> InboxItem -> Maybe Partner
partnerFor model item =
    case ( model.partnerAvailable, model.partner ) of
        ( True, Just partner ) ->
            if partner.itemId == item.id then
                Just partner

            else
                Nothing

        _ ->
            Nothing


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


{-| The Item in full. On a narrow pane a long text starts cut short, or the decision would
be screens away; “Show all” is hidden where the text has a place of its own.
-}
itemText : Model -> InboxItem -> Html Msg
itemText model item =
    let
        body =
            Dict.get item.id model.bodies |> Maybe.map .text |> Maybe.withDefault ""

        long =
            isNote item && (String.length body > 400 || List.length (String.lines body) > 8)
    in
    div [ classList [ ( "dg-inbox-text", True ), ( "is-long", long ) ] ]
        [ div [ class "dg-processor-heading" ]
            [ div []
                (h3 [] [ text item.title ]
                    -- An email's text starts with who sent it and when, which is the date that matters.
                    :: (if item.messageId == Nothing then
                            [ span [] [ text (itemMeta item) ] ]

                        else
                            []
                       )
                )
            , div [ class "dg-processor-heading-actions" ]
                (partnerButton model item
                    :: mailButton item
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
        , itemBody model item
        , if long then
            button [ class "dg-flat-button dg-inbox-show-all", attribute "aria-expanded" (Ui.boolAttribute model.textOpen), onClick ToggleText ]
                [ text
                    (if model.textOpen then
                        "Show less"

                     else
                        "Show all"
                    )
                ]

          else
            text ""
        ]


itemBody : Model -> InboxItem -> Html Msg
itemBody model item =
    if isAudio item.file.extension then
        div [ class "dg-inbox-recording" ]
            [ audio [ class "dg-inbox-audio", controls True, preload "metadata", src item.resourceUrl ] []
            , transcriptView model item
            ]

    else if isImage item.file.extension then
        div [ class "dg-inbox-photo" ]
            [ imageView "dg-inbox-preview" item
            , PhotoText.view
                { name = item.id, readable = model.readsPhotos && canReadText item.file.extension, read = ReadPhotoText item.id, edit = PhotoTextChanged item.id }
                (Dict.get item.id model.photoTexts)
            ]

    else
        case Dict.get item.id model.bodies |> Maybe.map .text of
            Nothing ->
                div [ class "dg-inbox-preview is-empty" ] [ text "Loading…" ]

            Just "" ->
                div [ class "dg-inbox-preview is-empty" ] [ text "No additional notes." ]

            Just body ->
                markdownView
                    (if item.messageId == Nothing then
                        "dg-inbox-preview"

                     else
                        "dg-inbox-preview is-mail"
                    )
                    body
                    item


{-| The decision for one Item, or for several made into one: what it is, then only what
that needs. The fields are keyed, so one coming or going leaves the others their focus.
-}
decisionForm : Model -> List InboxItem -> Html Msg
decisionForm model items =
    let
        form =
            model.form

        outcomeButton index kind =
            choiceButton (form.outcome == kind)
                (OutcomeChosen kind)
                [ id (outcomeId kind)
                , attribute "aria-keyshortcuts" ("Alt+" ++ String.fromInt (index + 1))

                -- One stop for Tab; the arrows move among them.
                , tabindex
                    (if form.outcome == kind then
                        0

                     else
                        -1
                    )
                ]
                [ text (outcomeName kind), keyHint (altKey model (String.fromInt (index + 1))) ]

        single =
            List.length items == 1

        -- What is rarely needed, folded; opened by itself when something is already in it.
        firstActionOpen =
            form.moreOpen || not (String.isEmpty form.nextAction)

        more name =
            ( "more", button [ type_ "button", class "dg-processing-more dg-flat-button", onClick ShowMore ] [ text name ] )

        keep =
            ( "keep"
            , label [ class "dg-processing-inline-toggle" ]
                [ input [ type_ "checkbox", checked form.fileOriginal, onCheck SetFileOriginal ] []
                , span []
                    [ text
                        (case items of
                            [ item ] ->
                                "Also keep the " ++ captureName item ++ " as reference"

                            _ ->
                                "Also keep the originals as reference"
                        )
                    ]
                ]
            )

        details =
            if form.moreOpen then
                [ ( "mode"
                  , processingField "Mode"
                        "optional"
                        [ Picker.view modePicker (modeSuggestions model) form.mode ]
                  )
                , ( "energy", processingField "Energy" "optional" [ energySelect form.energy ] )
                , ( "estimate", processingField "Estimate" "optional" [ estimateSelect form.estimate ] )
                ]

            else
                []

        foldedDetails =
            if form.moreOpen then
                []

            else
                [ more "+ Mode, energy, estimate" ]

        project hint =
            ( "project", projectField model items "Project" hint )

        outcome =
            ( "outcome", desiredOutcomeField model )

        fields =
            case form.outcome of
                NextAction ->
                    [ ( "action", actionField model items ), ( "context", contextField model ), project "optional", outcome ]
                        ++ details
                        ++ foldedDetails
                        ++ [ keep ]

                WaitingFor ->
                    [ ( "action", actionField model items ) ] ++ waitingFields form ++ [ project "optional", outcome, keep ]

                OnCalendar ->
                    [ ( "action", actionField model items ) ]
                        ++ scheduleFields form
                        ++ [ ( "context", contextField model ), project "optional", outcome ]
                        ++ details
                        ++ foldedDetails
                        ++ [ keep ]

                DidIt ->
                    [ ( "action", actionField model items ), project "optional", outcome, keep ]

                Reference ->
                    [ project "Left empty, it goes to General Reference.", outcome ]

                _ ->
                    [ project
                        (if single && List.all isNote items then
                            "Left empty, it is named after the Item."

                         else
                            "Choose one, or name a new one."
                        )
                    ]
                        ++ (if firstActionOpen then
                                [ outcome, ( "action", actionField model items ), ( "context", contextField model ) ]

                            else
                                [ outcome, more "+ First Action" ]
                           )
                        ++ [ keep ]
    in
    div [ class "dg-processing-form" ]
        [ div [ class "dg-choices dg-inbox-outcomes", attribute "role" "group", onOutcomeArrow ] (List.indexedMap outcomeButton outcomes)
        , Html.Keyed.node "div" [ class "dg-processing-fields" ] fields
        ]


asksContext : Outcome -> Bool
asksContext outcome =
    outcome == NextAction || outcome == OnCalendar || isParking outcome


actionField : Model -> List InboxItem -> Html Msg
actionField model items =
    let
        form =
            model.form

        name =
            case form.outcome of
                WaitingFor ->
                    "What are you waiting for?"

                DidIt ->
                    "What did you do?"

                SomedayMaybe ->
                    "First Action"

                Backlog ->
                    "First Action"

                _ ->
                    "Action"

        choices =
            tokenChoices model

        -- An Item done on the spot is called what it was, unless something else is typed.
        hint =
            case ( form.outcome, items ) of
                ( WaitingFor, _ ) ->
                    "Who, and for what"

                ( DidIt, [ item ] ) ->
                    if isNote item then
                        titlePrefill item

                    else
                        "What you did"

                ( DidIt, _ ) ->
                    "What you did"

                _ ->
                    "What is the next physical Action?"

        choice index token =
            button
                [ type_ "button"
                , tabindex -1
                , attribute "role" "option"
                , attribute "aria-selected" (Ui.boolAttribute (index == form.tokenIndex))
                , classList [ ( "dg-flat-button", True ), ( "is-active", index == form.tokenIndex ) ]
                , Html.Events.onMouseEnter (TokenHovered index)
                , Ui.preventMouseDown (TokenChosen token)
                ]
                [ span [] [ text (tokenName model token) ]
                , small []
                    [ text
                        (case token of
                            ContextToken _ ->
                                "Context"

                            ProjectToken _ ->
                                "Project"
                        )
                    ]
                ]
    in
    div [ class "dg-processing-field is-wide" ]
        [ div [ class "dg-processing-field-heading" ]
            [ label [ for nextActionId ] [ text name ]
            , case items of
                [ _ ] ->
                    useTitle model UseTitleAsAction ""

                _ ->
                    text ""
            , small [ class "dg-processing-token-hint" ]
                [ text
                    (if asksContext form.outcome then
                        "@ for the context, + for the Project"

                     else
                        "+ for the Project"
                    )
                ]
            ]
        , div [ class "dg-fuzzy-field" ]
            [ input
                [ type_ "text"
                , id nextActionId
                , value form.nextAction
                , placeholder hint
                , attribute "autocomplete" "off"
                , attribute "aria-expanded" (Ui.boolAttribute (not (List.isEmpty choices)))
                , onInput NextActionChanged
                , Html.Events.onBlur ActionLeft
                , onActionKey (not (List.isEmpty choices))
                ]
                []
            , if List.isEmpty choices then
                text ""

              else
                div [ class "dg-fuzzy-results", attribute "role" "listbox" ] (List.indexedMap choice choices)
            ]
        ]


{-| The arrows, Enter and Escape are the list's while it is open. Otherwise Enter goes on to the
next field. With ⌘ it is the processor's.
-}
onActionKey : Bool -> Html.Attribute Msg
onActionKey open =
    Html.Events.preventDefaultOn "keydown"
        (Decode.map3 (\key meta ctrl -> ( key, meta || ctrl ))
            Ui.keyDecoder
            (Decode.field "metaKey" Decode.bool)
            (Decode.field "ctrlKey" Decode.bool)
            |> Decode.andThen
                (\( key, held ) ->
                    if held then
                        Decode.fail "a shortcut"

                    else if open && List.member key [ ArrowDown, ArrowUp, Enter, Escape ] then
                        Decode.succeed ( ActionKey key, True )

                    else if key == Enter then
                        Decode.succeed ( ActionEntered, True )

                    else
                        Decode.fail "the field's own key"
                )
        )


{-| Out of the way of Tab, which goes from field to field: the key beside it does the same.
-}
useTitle : Model -> Msg -> String -> Html Msg
useTitle model message about =
    button
        [ type_ "button"
        , class "dg-flat-button dg-processing-use-title"
        , tabindex -1
        , attribute "aria-keyshortcuts" "Alt+T"
        , onClick message
        ]
        [ text "Use title", Ui.srOnly about, keyHint (altKey model "T") ]


{-| A key beside what it does, hidden from screen readers, which hear `aria-keyshortcuts`.
-}
keyHint : String -> Html Msg
keyHint keys =
    Html.kbd [ class "dg-choice-key", attribute "aria-hidden" "true" ] [ text keys ]


altKey : Model -> String -> String
altKey model key =
    if model.mac then
        "⌥" ++ key

    else
        "Alt+" ++ key


{-| The contexts used most as one click each, and a field for the others.
-}
contextField : Model -> Html Msg
contextField model =
    let
        chosen =
            Picker.selection model.form.context

        frequent =
            frequentContexts model

        shown =
            frequent ++ others frequent chosen

        field =
            fieldPicker model.form.context

        chip context =
            choiceButton (chosen == Just context) (ToggleContext context) [ tabindex -1 ] [ text context ]
    in
    div [ class "dg-processing-field is-wide", attribute "role" "group", attribute "aria-labelledby" "dg-inbox-context-name" ]
        [ div [ class "dg-processing-field-heading" ] [ span [ id "dg-inbox-context-name" ] [ text "Context" ] ]
        , div [ class "dg-choices" ]
            (List.map chip shown
                ++ [ Picker.view (contextPicker (List.isEmpty shown)) (contextsFor (contextOffers model) field model) field ]
            )
        ]


{-| What was chosen but isn't among the offered ones joins them.
-}
others : List a -> Maybe a -> List a
others offered chosen =
    case chosen of
        Just value ->
            if List.member value offered then
                []

            else
                [ value ]

        Nothing ->
            []


{-| A picker's field beside chips: a choice shows as a chip, so the field is empty again.
-}
fieldPicker : Picker a -> Picker a
fieldPicker picker =
    case Picker.selection picker of
        Just _ ->
            { picker | query = "", activeIndex = 0 }

        Nothing ->
            picker


{-| The next state of a context field, which offers these while nothing is typed. A chosen
context leaves no list for the keys to move in; ⌫ lets it go again.
-}
updateContext : Picker.PickerMsg String -> List String -> Model -> Picker String -> Picker String
updateContext pickerMsg offers model picker =
    case ( Picker.selection picker, pickerMsg ) of
        ( Just _, Picker.Keyed Backspace ) ->
            Picker.init "" Nothing

        ( Just _, Picker.Keyed _ ) ->
            picker

        _ ->
            Picker.update pickerMsg (contextsFor offers picker model) identity picker


{-| Whether this key press chose from the list, so the focus can go on to the next field.
-}
chosenByKey : Picker.PickerMsg a -> Picker a -> Picker a -> Bool
chosenByKey pickerMsg before after =
    case pickerMsg of
        Picker.Keyed Enter ->
            Picker.selection before == Nothing && Picker.selection after /= Nothing

        _ ->
            False


{-| The contexts used most: chips beside the field, and the list in the field before anything is
typed, so Tab and Enter do what a click on a chip does.
-}
frequentContexts : Model -> List String
frequentContexts model =
    Suggest.contexts 6 model.snapshot.actions


{-| On a touch screen the chips are under the thumb already, and the list would cover them.
-}
contextOffers : Model -> List String
contextOffers model =
    if model.touch then
        []

    else
        frequentContexts model


projectOffers : Model -> List Project
projectOffers model =
    if model.touch then
        []

    else
        offeredProjects model


{-| The Projects that sound like the Item, and the one last filed into.
-}
offeredProjects : Model -> List Project
offeredProjects model =
    let
        projects =
            model.snapshot.projects

        similar =
            List.filterMap (\projectId -> Data.findProject projectId projects) model.suggested

        last =
            model.lastProject |> Maybe.andThen (\typed -> projectNamed typed projects)
    in
    similar ++ others similar last


projectField : Model -> List InboxItem -> String -> String -> Html Msg
projectField model items name hint =
    let
        projects =
            model.snapshot.projects

        chosen =
            selectedProject model

        picked =
            Picker.selection model.form.project

        offered =
            offeredProjects model

        shown =
            offered ++ others offered picked

        chip project =
            choiceButton (Maybe.map .id chosen == Just project.id)
                (ToggleProject project)
                [ tabindex -1 ]
                [ span [] [ text (Hierarchy.breadcrumb projects project) ] ]

        field =
            fieldPicker model.form.project
    in
    div [ class "dg-processing-field is-wide" ]
        [ div [ class "dg-processing-field-heading" ]
            [ label [ for projectInputId ] [ text name ]
            , case items of
                [ item ] ->
                    -- A file's title is its name.
                    if isNote item then
                        useTitle model UseTitleAsProject " as a new Project's name"

                    else
                        text ""

                _ ->
                    text ""
            , small [] [ text hint ]
            ]
        , div [ class "dg-choices" ]
            (List.map chip shown
                ++ [ Picker.view (projectPicker model) (projectSuggestions field model) field ]
            )
        , projectLocation model
        ]


{-| Where the chosen Project leads. A new one is asked for it; an existing one shows its own
in a line that opens for editing.
-}
desiredOutcomeField : Model -> Html Msg
desiredOutcomeField model =
    let
        form =
            model.form

        written =
            String.trim form.desiredOutcome

        parking =
            isParking form.outcome && not (isSeveral model && model.decideEach)

        editor hint =
            processingField "Desired outcome"
                hint
                [ textarea [ id desiredOutcomeId, value form.desiredOutcome, placeholder "What will be true when this Project is complete?", Html.Attributes.rows 2, onInput DesiredOutcomeChanged ] [] ]
    in
    case ( selectedProject model, String.isEmpty (Picker.query form.project) ) of
        ( Just _, _ ) ->
            if form.outcomeOpen then
                editor "Saved in the Project."

            else if String.isEmpty written then
                button [ class "dg-flat-button dg-processing-more", onClick EditDesiredOutcome ] [ text "+ Desired outcome" ]

            else
                p [ class "dg-inbox-outcome-line" ]
                    [ span [] [ text ("Desired outcome: " ++ written) ]
                    , button [ class "dg-flat-button dg-processing-use-title", onClick EditDesiredOutcome ] [ text "Edit", Ui.srOnly " the Project's desired outcome" ]
                    ]

        ( Nothing, False ) ->
            editor "optional"

        ( Nothing, True ) ->
            if form.outcomeOpen || (parking && not (String.isEmpty written)) then
                editor "optional"

            else if parking then
                button [ class "dg-flat-button dg-processing-more", onClick EditDesiredOutcome ] [ text "+ Desired outcome" ]

            else
                text ""


energySelect : Maybe Energy -> Html Msg
energySelect current =
    Ui.labelled "Energy"
        (select [ tabindex 0, onInput (Energy.fromKey >> EnergyChanged) ]
            (option [ value "", selected (current == Nothing) ] [ text "Not set" ]
                :: List.map
                    (\energy ->
                        option [ value (Energy.key energy), selected (current == Just energy) ]
                            [ text (Energy.withSymbol energy) ]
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


processingField : String -> String -> List (Html Msg) -> Html Msg
processingField name hint children =
    div [ class "dg-processing-field" ]
        (div [ class "dg-processing-field-heading" ] [ span [] [ text name ], small [] [ text hint ] ] :: children)


waitingFields : Form -> List ( String, Html Msg )
waitingFields form =
    [ ( "since"
      , processingField "Waiting since"
            ""
            [ Ui.labelled "Waiting since" (input [ type_ "date", value form.waitingSince, onInput WaitingSinceChanged ] []) ]
      )
    , ( "follow-up"
      , processingField "Follow up"
            "optional"
            [ Ui.labelled "Follow up" (input [ type_ "date", value form.followUp, onInput FollowUpChanged ] []) ]
      )
    ]


scheduleFields : Form -> List ( String, Html Msg )
scheduleFields form =
    [ ( "date"
      , processingField "Date"
            ""
            [ Ui.labelled "Date" (input [ type_ "date", id dateId, value form.schedule.date, onInput ScheduledDateChanged, onEnter (EnteredBefore timeId) ] []) ]
      )
    , ( "time"
      , processingField "Time"
            "empty: all day"
            [ Ui.labelled "Time" (input [ type_ "time", id timeId, value form.schedule.time, onInput ScheduledTimeChanged, onEnter (EnteredBefore contextInputId) ] []) ]
      )
    , ( "duration"
      , if String.isEmpty form.schedule.time then
            text ""

        else
            processingField "Minutes"
                ""
                [ Ui.labelled "Minutes" (input [ type_ "number", id durationId, Html.Attributes.min "1", value form.schedule.duration, onInput ScheduledDurationChanged ] []) ]
      )
    ]


projectPicker : Model -> Picker.Config Project Msg
projectPicker model =
    Picker.config
        { placeholder = "Find or name a Project…"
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
                [ if List.isEmpty above then
                    text ""

                  else
                    div [ class "dg-processing-path" ]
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
            case Hierarchy.typedPath model.form.project.query projects of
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
                            Picker.query model.form.project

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


contextPicker : Bool -> Picker.Config String Msg
contextPicker alone =
    Picker.config
        { placeholder =
            if alone then
                "Name a context…"

            else
                "Other…"
        , label = identity
        , hint = always Nothing
        , tag = ContextPicker
        }
        |> Picker.withInputId contextInputId


modePicker : Picker.Config String Msg
modePicker =
    Picker.config
        { placeholder = "Search or name a mode…"
        , label = identity
        , hint = always Nothing
        , tag = ModePicker
        }
        |> Picker.withInputId modeId


projectSuggestions : Picker Project -> Model -> List Project
projectSuggestions picker model =
    if Picker.selection picker /= Nothing then
        []

    else if String.isEmpty (Picker.query picker) then
        projectOffers model

    else
        projectsMatching picker.query model |> List.take 8


projectsMatching : String -> Model -> List Project
projectsMatching query model =
    let
        known =
            Hierarchy.paths model.snapshot.projects

        finished project =
            if List.member (ProjectStatus.key project.status) [ "completed", "cancelled" ] then
                1

            else
                0
    in
    model.snapshot.projects
        |> List.map (\project -> ( project, Hierarchy.pathOf known project ))
        |> List.filter
            (\( project, path ) ->
                Ui.matches query
                    [ project.title
                    , path.breadcrumb
                    , Maybe.withDefault "" path.area
                    ]
            )
        |> List.sortBy (\( project, path ) -> ( finished project, path.breadcrumb ))
        |> List.map Tuple.first


contextsFor : List String -> Picker String -> Model -> List String
contextsFor offers picker model =
    if Picker.selection picker /= Nothing then
        []

    else if String.isEmpty (Picker.query picker) then
        offers

    else
        contextsMatching (Picker.query picker) model |> List.take 8


contextsMatching : String -> Model -> List String
contextsMatching query model =
    Data.contexts model.snapshot.actions
        |> List.filter (\candidate -> Ui.matches query [ candidate ])


modeSuggestions : Model -> List String
modeSuggestions model =
    if String.isEmpty (Picker.query model.form.mode) then
        []

    else
        Data.modes model.snapshot.actions
            |> List.filter (\candidate -> Ui.matches model.form.mode.query [ candidate ])
            |> List.take 8



-- DISPOSITION


{-| What pressing Process does, in words: what it makes, the rest of it, and what is missing.
-}
type alias Decision =
    { operation : Disposition, label : String, details : String, missing : List String }


{-| The Project field's next state. Typing “>” right after a Project, chosen or
highlighted in the list, completes its breadcrumb and starts a sub-project below it,
so the parent is always one that exists and only the new name is typed.
-}
pickProject : Picker.PickerMsg Project -> Model -> Picker Project
pickProject pickerMsg model =
    let
        current =
            model.form.project

        -- What the field shows: a chosen Project is a chip beside it, so then it is empty.
        field =
            fieldPicker current

        suggestions =
            projectSuggestions field model

        plain =
            Picker.update pickerMsg suggestions (Hierarchy.breadcrumb model.snapshot.projects) current

        parent =
            case Picker.selection current of
                Just chosen ->
                    Just chosen

                Nothing ->
                    let
                        highlighted =
                            if current.open then
                                List.drop current.activeIndex suggestions |> List.head

                            else
                                Nothing
                    in
                    -- A row moved to with the arrows wins; otherwise a Project named exactly.
                    if current.activeIndex > 0 then
                        highlighted

                    else
                        case selectedProject model of
                            Just exact ->
                                Just exact

                            Nothing ->
                                highlighted
    in
    case ( pickerMsg, parent ) of
        ( Picker.Keyed _, Just _ ) ->
            -- The keys choose from the list, which a chosen Project has not.
            if Picker.selection current == Nothing then
                plain

            else if pickerMsg == Picker.Keyed Backspace then
                Picker.init "" Nothing

            else
                current

        ( Picker.Typed typed, Just found ) ->
            if typed == field.query ++ ">" then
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
        form =
            model.form

        items =
            shownItems model

        several =
            isSeveral model

        action =
            actionText model

        context =
            Picker.query form.context

        project =
            selectedProject model

        path =
            Hierarchy.typedPath form.project.query model.snapshot.projects

        projectName =
            case ( project, path ) of
                ( Just found, _ ) ->
                    found.title

                ( Nothing, Hierarchy.Plain typed ) ->
                    typed

                ( Nothing, Hierarchy.Under _ leaf ) ->
                    leaf

                ( Nothing, Hierarchy.NoParent _ ) ->
                    Picker.query form.project

        intoProject =
            case ( project, projectName ) of
                ( Just found, _ ) ->
                    [ "in " ++ quoted found.title ]

                ( Nothing, "" ) ->
                    []

                ( Nothing, name ) ->
                    [ "in the new Project " ++ quoted name ]

        inContext =
            if asksContext form.outcome && not (String.isEmpty context) then
                [ context ]

            else
                []

        fromSeveral =
            if several && keepsAll model then
                [ "with the " ++ String.fromInt (List.length items) ++ " Items as support material" ]

            else if several && not form.fileOriginal then
                [ "with the text of all " ++ String.fromInt (List.length items) ++ " Items" ]

            else
                []

        described parts =
            parts |> List.map (\part -> "· " ++ part) |> String.join " "

        named name =
            if String.isEmpty action then
                name

            else
                name ++ " " ++ quoted action

        actionDecision name when =
            { operation =
                if form.fileOriginal then
                    FileAsReference

                else
                    CreateNextAction
            , label = named name
            , details = described (when ++ inContext ++ intoProject ++ fromSeveral)
            , missing =
                projectPathMissing model
                    ++ missingUnless (not (String.isEmpty action))
                        (if form.outcome == NextAction || form.outcome == OnCalendar then
                            "an Action"

                         else
                            "a few words"
                        )
                    ++ actionMissing model
            }

        parked operation place =
            { operation = operation
            , label =
                case project of
                    Just found ->
                        "Move " ++ quoted found.title ++ " to " ++ place

                    Nothing ->
                        place ++ " Project" ++ namedProject (parkedName projectName)
            , details =
                described
                    ((if String.isEmpty action then
                        []

                      else
                        ("Next Action " ++ quoted action) :: inContext
                     )
                        ++ fromSeveral
                    )
            , missing =
                projectPathMissing model
                    ++ missingUnless (not (String.isEmpty (parkedName projectName))) "a Project name"
                    ++ (if String.isEmpty action then
                            []

                        else
                            actionMissing model
                       )
            }

        -- Parked without a name, a Project is called after the Item: fine for a note, but a
        -- recording or picture only has a file name, and several Items have several.
        parkedName typed =
            case ( typed, items ) of
                ( "", [ item ] ) ->
                    if isNote item then
                        item.title

                    else
                        ""

                _ ->
                    typed
    in
    case form.outcome of
        NextAction ->
            actionDecision "Next Action" []

        WaitingFor ->
            actionDecision "Waiting Action" [ "since " ++ Date.display form.waitingSince ]

        OnCalendar ->
            actionDecision "Calendar Action"
                (if String.isEmpty form.schedule.date then
                    []

                 else if String.isEmpty form.schedule.time then
                    [ Date.display form.schedule.date ++ ", all day" ]

                 else
                    [ Date.display form.schedule.date ++ " " ++ form.schedule.time ]
                )

        DidIt ->
            actionDecision "Done:" []

        SomedayMaybe ->
            parked ParkAsSomeday "Someday/Maybe"

        Backlog ->
            parked ParkAsBacklog "Backlog"

        Reference ->
            { operation = FileAsReference
            , label =
                if String.isEmpty projectName then
                    "File in General Reference"

                else
                    "File with the support material of " ++ quoted projectName
            , details = ""
            , missing = projectPathMissing model
            }


{-| Several Items parked as a Project without an Action are kept in it, as nothing else holds their texts.
-}
keepsAll : Model -> Bool
keepsAll model =
    isParking model.form.outcome && String.isEmpty (String.trim model.form.nextAction)


{-| The Action's text. An Item done on the spot needs none of its own: its title says it.
-}
actionText : Model -> String
actionText model =
    case ( model.form.outcome, String.trim model.form.nextAction, shownItems model ) of
        ( DidIt, "", [ item ] ) ->
            if isNote item then
                titlePrefill item

            else
                ""

        ( _, typed, _ ) ->
            typed


{-| A path that names no parent is never created (the field says why).
-}
projectPathMissing : Model -> List String
projectPathMissing model =
    missingUnless
        (selectedProject model
            /= Nothing
            || Hierarchy.typedPathProblem (Hierarchy.typedPath model.form.project.query model.snapshot.projects)
            == Nothing
        )
        "a parent Project that exists"


missingUnless : Bool -> String -> List String
missingUnless given name =
    if given then
        []

    else
        [ name ]


{-| Several Items, each decided for itself. Nothing is processed while one is undecided.
-}
eachDecision : Model -> Decision
eachDecision model =
    let
        items =
            pickedItems model

        roles =
            List.map (\item -> ( item, rowFor item.id model )) items

        count role =
            List.filter (\( _, row ) -> row.role == Just role) roles |> List.length

        project =
            Picker.query model.form.project

        counted number noun =
            if number == 0 then
                []

            else
                [ Ui.plural number noun ]

        made =
            counted (count AsAction) "Next Action"
                ++ counted (count AsIdea) "idea"
                ++ counted (count AsNote)
                    (if String.isEmpty project then
                        "reference note"

                     else
                        "support note"
                    )

        makes =
            made
                ++ (if count AsDeleted == 0 then
                        []

                    else
                        [ String.fromInt (count AsDeleted) ++ " deleted" ]
                   )

        needsProject =
            count AsIdea > 0 && String.isEmpty project

        rowMissing ( item, row ) =
            case row.role of
                Nothing ->
                    [ "a decision for " ++ quoted item.title ]

                Just AsAction ->
                    if String.isEmpty (String.trim row.action) then
                        [ "an Action for " ++ quoted item.title ]

                    else if String.isEmpty (Picker.query row.context) then
                        [ "a context for " ++ quoted (String.trim row.action) ]

                    else
                        []

                Just _ ->
                    []

        missing =
            List.concatMap rowMissing roles

        fewMissing =
            -- The first two are enough to go on with.
            if List.length missing > 2 then
                List.take 2 missing ++ [ String.fromInt (List.length missing - 2) ++ " more" ]

            else
                missing
    in
    { operation = CreateNextAction
    , label =
        case ( selectedProject model, project ) of
            ( Just found, _ ) ->
                "In " ++ quoted found.title

            ( Nothing, "" ) ->
                "Without a Project"

            ( Nothing, name ) ->
                "New Project " ++ quoted name
    , details =
        if List.isEmpty makes then
            ""

        else
            "· " ++ spokenList makes
    , missing = projectPathMissing model ++ missingUnless (not needsProject) "a Project for the ideas" ++ fewMissing
    }


rowDecision : Model -> InboxItem -> Maybe ( InboxItemId, Base.InboxDecision )
rowDecision model item =
    let
        row =
            rowFor item.id model
    in
    row.role
        |> Maybe.map
            (\role ->
                ( item.id
                , case role of
                    AsAction ->
                        Base.InboxAction { action = String.trim row.action, context = Picker.query row.context }

                    AsIdea ->
                        Base.InboxIdea

                    AsNote ->
                        Base.InboxNote

                    AsDeleted ->
                        Base.InboxDelete
                )
            )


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


{-| What an Action of the chosen kind lacks besides its text.
-}
actionMissing : Model -> List String
actionMissing model =
    missingUnless (not (asksContext model.form.outcome) || not (String.isEmpty (Picker.query model.form.context))) "a context"
        ++ scheduleMissing model


scheduleMissing : Model -> List String
scheduleMissing model =
    let
        schedule =
            model.form.schedule

        hasDuration =
            String.toInt (String.trim schedule.duration) |> Maybe.map (\minutes -> minutes > 0) |> Maybe.withDefault False
    in
    if model.form.outcome /= OnCalendar then
        []

    else
        missingUnless (not (String.isEmpty schedule.date)) "a date"
            ++ missingUnless (String.isEmpty schedule.time || hasDuration) "a duration"


{-| Only what the chosen outcome asks for is sent: something typed before another outcome
was chosen isn't in sight any more.
-}
processingInput : Model -> Command.InboxInput
processingInput model =
    let
        form =
            model.form

        status =
            outcomeStatus form.outcome

        detailed =
            form.outcome == NextAction || form.outcome == OnCalendar

        only given filled empty =
            if given then
                filled

            else
                empty
    in
    { projectId = Maybe.map .id (Picker.selection form.project)
    , projectTitle = Picker.query form.project
    , desiredOutcome = String.trim form.desiredOutcome
    , nextAction = only (form.outcome /= Reference) (actionText model) ""
    , status = status
    , context = only (asksContext form.outcome) (Picker.query form.context) ""
    , mode = only detailed (String.trim (Picker.query form.mode)) ""
    , waitingSince = form.waitingSince
    , followUp = form.followUp
    , energy = only detailed form.energy Nothing
    , estimate = only detailed form.estimate Nothing
    , schedule = processingSchedule model
    , fileOriginal = form.fileOriginal || form.outcome == Reference
    }


{-| For several Items decided one by one, only the Project is shared.
-}
projectOnly : Command.InboxInput -> Command.InboxInput
projectOnly input =
    let
        none =
            Base.noInboxInput
    in
    { none | projectId = input.projectId, projectTitle = input.projectTitle, desiredOutcome = input.desiredOutcome }


processingSchedule : Model -> Maybe ScheduleInput
processingSchedule model =
    let
        schedule =
            model.form.schedule
    in
    if model.form.outcome /= OnCalendar then
        Nothing

    else if String.isEmpty schedule.time then
        Just (AllDayOn schedule.date)

    else
        String.toInt (String.trim schedule.duration)
            |> Maybe.map (TimedAt (schedule.date ++ "T" ++ String.left 5 schedule.time))


{-| The chosen Project, or the one an exactly typed title or breadcrumb names.
-}
selectedProject : Model -> Maybe Project
selectedProject model =
    case Picker.selection model.form.project of
        Just project ->
            Just project

        Nothing ->
            projectNamed (Picker.query model.form.project) model.snapshot.projects


projectNamed : String -> List Project -> Maybe Project
projectNamed name projects =
    let
        typed =
            String.toLower name
    in
    if String.isEmpty typed then
        Nothing

    else
        projects
            |> List.filter (\project -> String.toLower project.title == typed || String.toLower (Hierarchy.breadcrumb projects project) == typed)
            |> List.head


{-| The Item being looked at and decided: the selected row.
-}
currentItem : Model -> Maybe InboxItem
currentItem =
    selectedItem


{-| Oldest first, in the list and while processing: by day, then by the time of day it was
captured. An Item whose time isn't known comes first on its day; the id only breaks ties
within the same minute (new Items' ids grow with time).
-}
sortedItems : List InboxItem -> List InboxItem
sortedItems =
    List.sortBy (\item -> ( item.created, item.createdTime, item.id ))


{-| The image formats Obsidian's window can show, as `src/ui/image-input.ts` lists them.
-}
isImage : String -> Bool
isImage extension =
    List.member (String.toLower extension)
        [ "avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp" ]


{-| The pictures the Mac's text recognition takes, as `src/domain/photo-text.ts` lists them.
-}
canReadText : String -> Bool
canReadText extension =
    isImage extension && String.toLower extension /= "svg"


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

    else if isImage item.file.extension then
        "picture"

    else
        "file"


isAudio : String -> Bool
isAudio extension =
    List.member (String.toLower extension)
        [ "3gp", "aac", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav", "webm" ]



-- DECODING


flagsDecoder : Decoder Flags
flagsDecoder =
    Decode.map8 Flags
        (Decode.field "snapshot" Data.snapshotDecoder)
        (Decode.field "initialProcessing" Decode.bool)
        (Decode.oneOf [ Decode.field "projectIssues" Decode.int, Decode.succeed 0 ])
        (Decode.oneOf [ Decode.field "mac" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.field "partner" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.field "transcribe" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.field "readText" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.field "touch" Decode.bool, Decode.succeed False ])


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

                    "focus-list" ->
                        Decode.succeed FocusListEvent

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
