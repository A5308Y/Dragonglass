port module ProjectReview exposing (main)

import Browser
import Browser.Dom as Dom
import Dict exposing (Dict)
import Gtd.ActionStatus as ActionStatus
import Gtd.Command.ProjectReview as Command exposing (Command)
import Gtd.Data as Data exposing (Action, Project, Snapshot)
import Gtd.Energy as Energy
import Gtd.Estimate as Estimate
import Gtd.Hierarchy as Hierarchy
import Gtd.Id exposing (ProjectId)
import Gtd.Mode as Mode
import Gtd.ProjectStatus as ProjectStatus
import Gtd.Ui as Ui
import Kit.Date as Date
import Kit.Host as Host exposing (Requests)
import Kit.Picker as Picker exposing (Picker)
import Kit.Ui as Ui
import Html exposing (Html, button, div, h2, h3, h4, img, input, li, node, p, section, span, strong, text, textarea, ul)
import Html.Attributes exposing (alt, attribute, checked, class, classList, disabled, id, placeholder, src, style, tabindex, type_, value)
import Html.Events exposing (onCheck, onClick, onInput)
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Set exposing (Set)
import Process
import Task


port reviewToHost : Encode.Value -> Cmd msg


port reviewFromHost : (Decode.Value -> msg) -> Sub msg


type alias DiaryEntry =
    { timestamp : String, body : String }


type alias ReviewData =
    { projectId : ProjectId, desiredOutcome : String, diary : List DiaryEntry }


{-| What a host reply should finish.
-}
type Pending
    = IgnoreReply
    | Reviewed ProjectId
    | Parked ProjectId
    | Unparked ProjectId
    | Captured String
    | FinishedOverview
    -- Deleting or completing the tree, which the host may decline after asking; moves on only once done.
    | AdvanceIfDone ProjectId
    | AppendDiary
    | ClearCapture ProjectId
    -- The Next Action the tree was missing: once it is there, the tree is reviewed.
    | AddedLastStep


{-| What happened in a tree since it was last reviewed.
-}
type alias Look =
    { reviewed : String, daysAgo : Int, done : List String, imageUrl : String }


{-| All active Projects on one page, once a week. The host decides when it is due and what each row says.
-}
type alias Overview =
    { due : Bool, projects : List OverviewProject, added : Int, completed : Int }


type alias OverviewProject =
    { id : ProjectId, title : String, area : String, next : String, quietWeeks : Int, imageUrl : String, focus : Bool }


{-| Which Projects need an Action, and which block each review root. The host
decides both, so this view never re-implements what counts as a moving Action.
-}
type alias Health =
    { needsAction : Set ProjectId
    , blockers : Dict ProjectId (List ProjectId)
    }


type alias Model =
    { snapshot : Snapshot
    , queue : List ProjectId

    -- Put off with "Not now", today or earlier: unreviewed still, and asked again tomorrow.
    , later : List ProjectId

    -- Every active tree, due or not.
    , total : Int
    , looks : Dict ProjectId Look
    , nextDue : String
    , isMobile : Bool
    , health : Health
    , supportCounts : Dict ProjectId Int
    , reviewData : Maybe ReviewData
    , desiredOutcome : String
    , diaryInput : String
    , actionTitle : String
    , project : Picker Project
    , context : Picker String
    , mode : Picker String

    -- The next step is being changed: every open Action with its controls, and the field for a new one.
    , changing : Bool
    , showDetails : Bool
    , showLoose : Bool
    , editingOutcome : Bool

    -- A new Project takes no answer for a moment, so a double tap can't answer two.
    , ready : Bool
    , asked : Int
    , requests : Requests Pending
    , saving : Bool
    , error : Maybe String

    -- The tree's Completed sub-projects, folded away at the bottom until opened; closed for each new tree.
    , showCompleted : Bool
    , overview : Overview

    -- Opened from Today, whatever is due in the review; leaving it leads back there.
    , overviewAsked : Bool

    -- Moved to Someday/Maybe here: their rows stay, with "Undo". `moved` also keeps the rows the host no longer has.
    , parked : Set ProjectId
    , moved : List OverviewProject
    , missing : String
    , captured : String
    }


type Msg
    = GotHost Decode.Value
    | Ready Int
    | NotNow
    | ShowLater
    | ChangeNextStep
    | EditOutcome
    | ToggleDetails
    | ToggleLoose
    | OutcomeChanged String
    | DiaryChanged String
    | AddDiaryText String
    | ActionTitleChanged String
    | ProjectPicker (Picker.PickerMsg Project)
    | ContextPicker (Picker.PickerMsg String)
    | ModePicker (Picker.PickerMsg String)
    | AddActionNow
    | CompleteReview
    | MoveToSomeday
    | CompleteProject
    | DeleteProject
    | ToggleCompleted
    | Park OverviewProject
    | Unpark ProjectId
    | MissingChanged String
    | CaptureMissing
    | FinishOverview
    | Send Pending Command
    | NoOp


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , subscriptions = \_ -> reviewFromHost GotHost
        , view = view
        }


type alias SupportCount =
    { projectId : ProjectId, count : Int }


type alias Flags =
    { snapshot : Snapshot, queue : Queue, health : Health, looks : Looks, supportCounts : List SupportCount, isMobile : Bool, overview : Overview }


type alias Queue =
    { queue : List ProjectId, later : List ProjectId, total : Int }


type alias Looks =
    { looks : Dict ProjectId Look, nextDue : String }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    case Decode.decodeValue flagsDecoder flags of
        Ok decoded ->
            let
                empty =
                    emptyModel Nothing
            in
            loadCurrent
                { empty
                    | snapshot = decoded.snapshot
                    , queue = decoded.queue.queue
                    , later = decoded.queue.later
                    , total = decoded.queue.total
                    , health = decoded.health
                    , looks = decoded.looks.looks
                    , nextDue = decoded.looks.nextDue
                    , supportCounts = countsDict decoded.supportCounts
                    , isMobile = decoded.isMobile
                    , overview = decoded.overview
                }

        Err error ->
            ( emptyModel (Just (Decode.errorToString error)), Cmd.none )


countsDict : List SupportCount -> Dict ProjectId Int
countsDict counts =
    Dict.fromList (List.map (\item -> ( item.projectId, item.count )) counts)


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            receiveHost value model

        Ready asked ->
            ( { model | ready = model.ready || asked == model.asked }, Cmd.none )

        NotNow ->
            case ( model.ready, currentProject model ) of
                ( True, Just project ) ->
                    let
                        ( sent, sendCmd ) =
                            send IgnoreReply (Command.PutOffReview project.id) { model | later = model.later ++ [ project.id ] }

                        ( moved, loadCmd ) =
                            advance project.id sent
                    in
                    ( moved, Cmd.batch [ sendCmd, loadCmd ] )

                _ ->
                    ( model, Cmd.none )

        ShowLater ->
            loadCurrent { model | queue = model.later, later = [] }

        ChangeNextStep ->
            ( { model | changing = True }, focus "dg-look-step" )

        EditOutcome ->
            ( { model | editingOutcome = True }, focus "dg-look-outcome" )

        ToggleDetails ->
            ( { model | showDetails = not model.showDetails }, Cmd.none )

        ToggleLoose ->
            ( { model | showLoose = not model.showLoose }, Cmd.none )

        OutcomeChanged outcome ->
            ( { model | desiredOutcome = outcome }, Cmd.none )

        DiaryChanged entry ->
            ( { model | diaryInput = entry }, Cmd.none )

        AddDiaryText entry ->
            case ( currentProject model, String.isEmpty (String.trim entry) ) of
                ( Just project, False ) ->
                    send AppendDiary (Command.AddDiaryEntry project.id entry) model

                _ ->
                    ( model, Cmd.none )

        ActionTitleChanged actionTitle ->
            ( { model | actionTitle = actionTitle }, Cmd.none )

        ProjectPicker pickerMsg ->
            ( { model | project = Picker.update pickerMsg (projectSuggestions model) (projectLabel model) model.project }, Cmd.none )

        ContextPicker pickerMsg ->
            ( { model | context = Picker.update pickerMsg (contextSuggestions model) identity model.context }, Cmd.none )

        ModePicker pickerMsg ->
            ( { model | mode = Picker.update pickerMsg (modeSuggestions model) identity model.mode }, Cmd.none )

        AddActionNow ->
            case ( model.saving, capture model ) of
                ( False, Just fields ) ->
                    send
                        (if List.map .id (blockingProjects model) == [ fields.projectId ] then
                            AddedLastStep

                         else
                            ClearCapture fields.projectId
                        )
                        (Command.CreateReviewAction fields)
                        model

                _ ->
                    ( model
                    , if needsContext model then
                        focus "dg-look-context"

                      else
                        Cmd.none
                    )

        CompleteReview ->
            if model.ready && List.isEmpty (blockingProjects model) then
                reviewed model

            else
                ( model, Cmd.none )

        MoveToSomeday ->
            case ( model.ready, currentProject model ) of
                ( True, Just project ) ->
                    sendAndAdvance project.id (Command.MoveReviewToSomeday project.id (loadedOutcome project model) (activeProjectIds model)) model

                _ ->
                    ( model, Cmd.none )

        CompleteProject ->
            case ( model.ready, currentProject model ) of
                ( True, Just project ) ->
                    send (AdvanceIfDone project.id) (Command.CompleteReviewProject project.id (loadedOutcome project model)) { model | saving = True }

                _ ->
                    ( model, Cmd.none )

        DeleteProject ->
            case currentProject model of
                Just project ->
                    send (AdvanceIfDone project.id) (Command.TrashProject project.id) { model | saving = True }

                Nothing ->
                    ( model, Cmd.none )

        ToggleCompleted ->
            ( { model | showCompleted = not model.showCompleted }, Cmd.none )

        Park row ->
            if changingRow row.id model then
                ( model, Cmd.none )

            else
                send (Parked row.id)
                    (Command.ParkProject row.id)
                    { model
                        | parked = Set.insert row.id model.parked
                        , moved = row :: List.filter (\known -> known.id /= row.id) model.moved
                    }

        Unpark projectId ->
            if changingRow projectId model then
                ( model, Cmd.none )

            else
                send (Unparked projectId) (Command.UnparkProject projectId) { model | parked = Set.remove projectId model.parked }

        MissingChanged typed ->
            ( { model | missing = typed, captured = "" }, Cmd.none )

        CaptureMissing ->
            if String.trim model.missing == "" || model.saving then
                ( model, Cmd.none )

            else
                send (Captured (String.trim model.missing)) (Command.CaptureInboxItem (String.trim model.missing)) model

        FinishOverview ->
            if model.ready && not model.saving then
                send FinishedOverview Command.FinishOverview model

            else
                ( model, Cmd.none )

        Send pending command ->
            send pending command model

        NoOp ->
            ( model, Cmd.none )


{-| Marks the current tree reviewed and goes on to the next.
-}
reviewed : Model -> ( Model, Cmd Msg )
reviewed model =
    case currentProject model of
        Just project ->
            sendAndAdvance project.id (Command.CompleteProjectReview project.id (loadedOutcome project model) (activeProjectIds model)) model

        Nothing ->
            ( model, Cmd.none )


{-| Focuses in the next Project, whose page may still be scrolled to where the one before it was left.
-}
fromTheTop : String -> Cmd Msg
fromTheTop target =
    Dom.setViewportOf "dg-look-page" 0 0
        |> Task.onError (\_ -> Task.succeed ())
        |> Task.andThen (\_ -> Dom.focus target)
        |> Task.attempt (\_ -> NoOp)


focus : String -> Cmd Msg
focus target =
    Dom.focus target |> Task.attempt (\_ -> NoOp)


send : Pending -> Command -> Model -> ( Model, Cmd Msg )
send pending command model =
    let
        ( requestId, requests ) =
            Host.issue pending model.requests
    in
    ( { model | requests = requests, saving = hasSavingRequest requests }
    , reviewToHost (Host.envelope requestId (Command.encode command))
    )


hasSavingRequest : Requests Pending -> Bool
hasSavingRequest requests =
    Host.pending requests
        |> List.any
            (\pending ->
                case pending of
                    Reviewed _ ->
                        False

                    AdvanceIfDone _ ->
                        True

                    ClearCapture _ ->
                        True

                    AddedLastStep ->
                        True

                    AppendDiary ->
                        False

                    Parked _ ->
                        True

                    Unparked _ ->
                        True

                    Captured _ ->
                        True

                    FinishedOverview ->
                        True

                    IgnoreReply ->
                        False
            )


{-| Sends a review decision and moves on to the next tree at once, without waiting
for the writes: they touch every Project in the tree, and that can take a while.
A failure brings the tree back to the front of the queue.
-}
sendAndAdvance : ProjectId -> Command -> Model -> ( Model, Cmd Msg )
sendAndAdvance projectId command model =
    let
        ( sent, sendCmd ) =
            send (Reviewed projectId) command model

        ( moved, loadCmd ) =
            advance projectId sent
    in
    ( moved, Cmd.batch [ sendCmd, loadCmd ] )


advance : ProjectId -> Model -> ( Model, Cmd Msg )
advance projectId model =
    loadCurrent
        { model
            | queue = List.filter ((/=) projectId) model.queue
        }


loadCurrent : Model -> ( Model, Cmd Msg )
loadCurrent old =
    let
        model =
            { old | ready = False, asked = old.asked + 1 }

        soon =
            Process.sleep 350 |> Task.perform (\_ -> Ready model.asked)
    in
    case currentProject model of
        Just project ->
            let
                ( sent, cmd ) =
                    send IgnoreReply (Command.LoadReviewProject project.id) (resetProjectForm model)
            in
            ( sent
            , Cmd.batch
                [ cmd
                , soon
                , fromTheTop
                    (if List.isEmpty (blockingProjects model) then
                        "dg-look-main"

                     else if model.isMobile then
                        -- The keyboard would cover what the step is for.
                        "dg-look-title"

                     else
                        "dg-look-step"
                    )
                ]
            )

        Nothing ->
            ( resetProjectForm model, Cmd.batch [ soon, focus "dg-look-end" ] )


{-| A fresh capture form, aimed at the first Project in the tree that still needs
a Next Action so the obvious next keystroke is the right one.
-}
resetProjectForm : Model -> Model
resetProjectForm model =
    let
        target =
            case blockingProjects model of
                first :: _ ->
                    Just first

                [] ->
                    case missingNextProjects model of
                        first :: _ ->
                            Just first

                        [] ->
                            currentProject model
    in
    { model
        | reviewData = Nothing
        , desiredOutcome = ""
        , diaryInput = ""
        , actionTitle = ""
        , project =
            case target of
                Just project ->
                    Picker.init (projectLabel model project) (Just project)

                Nothing ->
                    Picker.init "" Nothing
        , context = Picker.init "" Nothing
        , mode = Picker.init "" Nothing
        , error = Nothing
        , showCompleted = False
        , changing = False
        , showDetails = False
        , editingOutcome = False
    }



-- HOST EVENTS


type HostEvent
    = SnapshotEvent Snapshot
    | ReviewDataEvent ReviewData
    | SupportCountsEvent (List SupportCount)
    | HealthEvent Health
    | LooksEvent Looks
    | OverviewEvent Overview
    | ShowOverviewEvent Bool
    | QueueEvent Queue
    | Replied Host.Outcome


receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    case Decode.decodeValue hostEventDecoder value of
        Err _ ->
            ( model, Cmd.none )

        Ok (SnapshotEvent snapshot) ->
            let
                ids =
                    Set.fromList (List.map .id snapshot.projects)

                known projectId =
                    Set.member projectId ids

                next =
                    { model | snapshot = snapshot, queue = List.filter known model.queue, later = List.filter known model.later }
            in
            if Maybe.map .id (currentProject next) == Maybe.map .id (currentProject model) then
                ( next, Cmd.none )

            else
                -- Another tree is in front: the queue came before its Projects, or the tree was deleted
                -- elsewhere. Its outcome and diary have to be read, not taken from the tree before it.
                loadCurrent next

        Ok (SupportCountsEvent counts) ->
            ( { model | supportCounts = countsDict counts }, Cmd.none )

        Ok (HealthEvent health) ->
            ( { model | health = health }, Cmd.none )

        Ok (LooksEvent looks) ->
            ( { model | looks = looks.looks, nextDue = looks.nextDue }, Cmd.none )

        Ok (OverviewEvent overview) ->
            let
                shown =
                    Set.fromList (List.map .id overview.projects)
            in
            ( { model
                | overview = overview
                , moved = List.filter (\row -> Set.member row.id model.parked || not (Set.member row.id shown)) model.moved
              }
            , Cmd.none
            )

        Ok (ShowOverviewEvent asked) ->
            if asked then
                ( { model | overviewAsked = True }, fromTheTop "dg-look-end" )

            else if model.overviewAsked then
                loadCurrent { model | overviewAsked = False }

            else
                ( model, Cmd.none )

        Ok (QueueEvent { queue, later, total }) ->
            -- The review opened before the vault was read, or on an earlier day; this is what is due now.
            let
                next =
                    { model | queue = queue, later = later, total = total }
            in
            if List.head queue == List.head model.queue && currentProject model /= Nothing then
                ( next, Cmd.none )

            else
                loadCurrent next

        Ok (ReviewDataEvent data) ->
            if List.head model.queue == Just data.projectId && Maybe.map .projectId model.reviewData /= Just data.projectId then
                ( { model | reviewData = Just data, desiredOutcome = data.desiredOutcome }, Cmd.none )

            else
                ( model, Cmd.none )

        Ok (Replied outcome) ->
            let
                ( pending, requests ) =
                    Host.resolve outcome.requestId model.requests

                next =
                    { model | requests = requests, saving = hasSavingRequest requests }
            in
            case ( outcome.result, pending ) of
                ( Err message, Just (Reviewed projectId) ) ->
                    -- The tree was already left behind; bring it back so nothing is lost.
                    loadCurrent { next | queue = projectId :: List.filter ((/=) projectId) next.queue }
                        |> Tuple.mapFirst (\back -> { back | error = Just message })

                ( Err message, Just (Parked projectId) ) ->
                    ( { next | error = Just message, parked = Set.remove projectId next.parked }, Cmd.none )

                ( Err message, Just (Unparked projectId) ) ->
                    ( { next | error = Just message, parked = Set.insert projectId next.parked }, Cmd.none )

                ( Err message, _ ) ->
                    ( { next | error = Just message }, Cmd.none )

                ( Ok _, Just IgnoreReply ) ->
                    -- Reading the Project brought back must not wipe out why it is back.
                    ( next, Cmd.none )

                ( Ok resultValue, _ ) ->
                    finish (Maybe.withDefault IgnoreReply pending)
                        resultValue
                        { next | error = Nothing }


finish : Pending -> Decode.Value -> Model -> ( Model, Cmd Msg )
finish pending resultValue model =
    case pending of
        Reviewed _ ->
            ( model, Cmd.none )

        AddedLastStep ->
            reviewed model

        AdvanceIfDone projectId ->
            case Decode.decodeValue Decode.bool resultValue of
                Ok True ->
                    advance projectId model

                _ ->
                    ( model, Cmd.none )

        AppendDiary ->
            case Decode.decodeValue diaryDecoder resultValue of
                Ok entry ->
                    ( { model
                        | reviewData = Maybe.map (\data -> { data | diary = entry :: data.diary }) model.reviewData
                        , diaryInput = ""
                      }
                    , Cmd.none
                    )

                Err _ ->
                    ( model, Cmd.none )

        ClearCapture addedTo ->
            ( { model
                | actionTitle = ""
                , context = Picker.init "" Nothing
                , mode = Picker.init "" Nothing
                , project =
                    -- On to the next Project without a step; the index may not have read this one's yet.
                    case List.filter (\project -> project.id /= addedTo) (blockingProjects model) of
                        next :: _ ->
                            Picker.init (projectLabel model next) (Just next)

                        [] ->
                            model.project
              }
            , focus "dg-look-step"
            )

        Parked _ ->
            ( model, Cmd.none )

        Unparked _ ->
            ( model, Cmd.none )

        Captured title ->
            ( { model | missing = "", captured = title }, focus "dg-look-missing" )

        FinishedOverview ->
            if model.overviewAsked then
                send IgnoreReply Command.LeaveReview model

            else
                let
                    overview =
                        model.overview
                in
                loadCurrent { model | overview = { overview | due = False }, parked = Set.empty, moved = [] }

        IgnoreReply ->
            ( model, Cmd.none )



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "dg-view dg-review-view" ]
        [ -- The tab already shows the name.
          h2 [] [ Ui.srOnly "Project Review" ]
        , if showsOverview model then
            viewOverview model

          else
            case currentProject model of
                Just project ->
                    viewProject model project

                Nothing ->
                    viewEnd model
        ]


{-| The overview comes once a week, when nothing is left to ask, or whenever Today opens it.
It never needs every Project reviewed first, and "Enough for now" leaves it for another day.
-}
showsOverview : Model -> Bool
showsOverview model =
    (model.snapshot.revision /= 0)
        && (model.overviewAsked || (currentProject model == Nothing && model.overview.due && not (List.isEmpty (overviewRows model))))


{-| The active Projects, and those moved to Someday/Maybe here, which keep their place.
-}
overviewRows : Model -> List OverviewProject
overviewRows model =
    let
        shown =
            Set.fromList (List.map .id model.overview.projects)
    in
    List.filter (\row -> not (Set.member row.id shown)) model.moved
        |> List.foldl insertRow model.overview.projects


{-| Puts a row back where the host's order (area, then title; no area last) had it.
-}
insertRow : OverviewProject -> List OverviewProject -> List OverviewProject
insertRow row rows =
    let
        place entry =
            ( if entry.area == "" then
                1

              else
                0
            , String.toLower entry.area
            , String.toLower entry.title
            )

        ( before, after ) =
            List.partition (\entry -> place entry < place row) rows
    in
    before ++ row :: after


{-| A row whose last change is still being written takes no other, so a double tap can't undo it.
-}
changingRow : ProjectId -> Model -> Bool
changingRow projectId model =
    List.any (\pending -> pending == Parked projectId || pending == Unparked projectId) (Host.pending model.requests)


viewOverview : Model -> Html Msg
viewOverview model =
    let
        rows =
            overviewRows model

        active =
            List.filter (\row -> not (Set.member row.id model.parked)) rows

        areas =
            List.foldr
                (\row known ->
                    if List.head known == Just row.area then
                        known

                    else
                        row.area :: known
                )
                []
                rows

        -- Sub-projects have no row here, but count all the same.
        inFocus =
            List.length (List.filter .focus model.snapshot.projects)

        news =
            List.filterMap identity
                [ countOf model.overview.added "new"
                , countOf model.overview.completed "completed"
                ]
    in
    div [ class "dg-look dg-overview" ]
        [ div [ class "dg-look-bar" ]
            [ span [ class "dg-look-count" ] [ text "Weekly overview" ]
            , button [ class "dg-flat-button", onClick (Send IgnoreReply Command.LeaveReview) ] [ text "Enough for now" ]
            ]
        , div [ id "dg-look-page", class "dg-look-page" ]
            [ viewError model
            , h3 [ id "dg-look-end", class "dg-look-title", tabindex -1 ] [ text (Ui.plural (List.length active) "active Project") ]
            , p [ class "dg-muted" ]
                [ text
                    ("Is this all of it, is it too much, and what comes first?"
                        ++ (if List.isEmpty news then
                                ""

                            else
                                " Since last time: " ++ String.join ", " news ++ "."
                           )
                    )
                ]
            , div [ class "dg-overview-list" ]
                (List.map
                    (\area ->
                        viewOverviewArea model
                            { name = area, named = area /= "" || List.length areas > 1 }
                            (List.filter (.area >> (==) area) rows)
                    )
                    areas
                )
            ]
        , div [ class "dg-look-answers" ]
            [ div [ class "dg-overview-missing" ]
                [ Ui.labelled "Is something missing?"
                    (input
                        [ id "dg-look-missing"
                        , type_ "text"
                        , value model.missing
                        , placeholder "Is something missing?"
                        , onInput MissingChanged
                        , Ui.onEnter { enter = CaptureMissing, ignore = NoOp }
                        ]
                        []
                    )
                , button [ disabled (String.trim model.missing == "" || model.saving), onClick CaptureMissing ] [ text "Add to Inbox" ]
                ]
            , p [ class "dg-look-facts", attribute "role" "status" ]
                [ text
                    (if model.captured == "" then
                        ""

                     else
                        "“" ++ model.captured ++ "” is in your Inbox."
                    )
                ]
            , if inFocus == 0 then
                text ""

              else
                p [ class "dg-overview-focus" ]
                    [ span [ class "dg-star", attribute "aria-hidden" "true" ] [ text "★ " ], text (String.fromInt inFocus ++ " in focus") ]
            , button [ class "mod-cta", disabled model.saving, onClick FinishOverview ] [ text "That’s all of it" ]
            ]
        ]


{-| An area's rows. A short area stays in one column; a long one may go on in the next, but never
leaves its heading behind.
-}
viewOverviewArea : Model -> { name : String, named : Bool } -> List OverviewProject -> Html Msg
viewOverviewArea model { name, named } rows =
    let
        active =
            List.filter (\row -> not (Set.member row.id model.parked)) rows

        heading =
            if named then
                h4 []
                    [ text
                        (if name == "" then
                            "No area"

                         else
                            name
                        )
                    , span [ class "dg-muted" ] [ text (" " ++ String.fromInt (List.length active)) ]
                    ]

            else
                text ""

        lines =
            List.map (viewOverviewRow model) rows
    in
    section [ classList [ ( "is-short", List.length rows <= 8 ) ] ]
        (div [ class "dg-overview-start" ] (heading :: List.take 1 lines) :: List.drop 1 lines)


countOf : Int -> String -> Maybe String
countOf count name =
    if count == 0 then
        Nothing

    else
        Just (String.fromInt count ++ " " ++ name)


viewOverviewRow : Model -> OverviewProject -> Html Msg
viewOverviewRow model row =
    let
        parked =
            Set.member row.id model.parked
    in
    div [ classList [ ( "dg-overview-row", True ), ( "is-parked", parked ) ] ]
        [ if row.imageUrl == "" then
            span [ class "dg-overview-image" ] []

          else
            img [ class "dg-overview-image", src row.imageUrl, alt "" ] []
        , div [ class "dg-overview-main" ]
            [ div [ class "dg-overview-title" ] [ text row.title ]
            , div [ classList [ ( "dg-overview-next", True ), ( "is-quiet", row.quietWeeks > 0 ) ] ]
                [ text
                    (if parked then
                        "Moved to Someday/Maybe"

                     else if row.quietWeeks > 0 then
                        "Nothing done for " ++ Ui.plural row.quietWeeks "week"

                     else
                        row.next
                    )
                ]
            ]
        , if parked then
            button [ class "dg-flat-button", onClick (Unpark row.id) ] [ text "Undo", Ui.srOnly (": " ++ row.title) ]

          else
            button
                [ classList [ ( "dg-overview-star dg-flat-button", True ), ( "is-in-focus", row.focus ) ]
                , onClick (Send IgnoreReply (Command.SetProjectFocus row.id (not row.focus)))
                ]
                (if row.focus then
                    Ui.iconLabel "★" ("Take out of focus: " ++ row.title)

                 else
                    Ui.iconLabel "☆" ("Put in focus: " ++ row.title)
                )
        , if parked then
            text ""

          else
            button [ class "dg-flat-button", onClick (Park row) ] [ text "Someday", Ui.srOnly (": " ++ row.title) ]
        ]


{-| Nothing left to ask. Someday/Maybe and the Actions without a Project are offered here, not put in the way.
-}
viewEnd : Model -> Html Msg
viewEnd model =
    let
        putOff =
            List.length model.later

        loose =
            looseActions model

        ( headline, line ) =
            if model.snapshot.revision == 0 && model.error == Nothing then
                ( "Reading your Projects…", "" )

            else if putOff > 0 then
                ( "Enough reviewed for now"
                , Ui.plural putOff "Project"
                    ++ (if putOff == 1 then
                            " you put off asks again tomorrow."

                        else
                            " you put off ask again tomorrow."
                       )
                )

            else if model.total == 0 then
                ( "No active Projects", "" )

            else
                ( "All Projects reviewed"
                , if model.nextDue == "" then
                    "Each one asks again in a week."

                  else
                    "The next one is due on " ++ Date.display model.nextDue ++ "."
                )
    in
    div [ class "dg-look" ]
        [ div [ class "dg-look-page dg-look-end" ]
            [ viewError model
            , if putOff > 0 then
                text ""

              else
                div [ class "dg-empty-art is-calm", attribute "aria-hidden" "true" ] []
            , h3 [ id "dg-look-end", class "dg-look-title", tabindex -1 ] [ text headline ]
            , if line == "" then
                text ""

              else
                p [ class "dg-muted" ] [ text line ]
            , div [ class "dg-look-end-steps" ]
                [ button [ class "mod-cta", onClick (Send IgnoreReply Command.LeaveReview) ] [ text "Back to Today" ]
                , if putOff > 0 then
                    button [ onClick ShowLater ]
                        [ text
                            (if putOff == 1 then
                                "Look at it now"

                             else
                                "Look at them now"
                            )
                        ]

                  else
                    text ""
                , button [ onClick (Send IgnoreReply Command.OpenSomedayReview) ] [ text "Look at Someday/Maybe" ]
                ]
            , if List.isEmpty loose then
                text ""

              else
                viewLooseActions model loose
            ]
        ]


{-| Open Actions that belong to no Project, or to one that no longer exists. No Project
shows them, so they are offered at the end.
-}
viewLooseActions : Model -> List Action -> Html Msg
viewLooseActions model actions =
    section [ class "dg-look-more" ]
        [ disclosure model.showLoose ToggleLoose (Ui.plural (List.length actions) "Action" ++ " without a Project")
        , if model.showLoose then
            div [ class "dg-look-details" ]
                [ p [ class "dg-muted" ] [ text "Open one to give it a Project, tick it off, or delete it. An Action that stands on its own can stay." ]
                , div [ class "dg-action-rows" ] (List.map (viewActionRow model) actions)
                ]

          else
            text ""
        ]


disclosure : Bool -> Msg -> String -> Html Msg
disclosure open msg name =
    button [ class "dg-look-disclosure dg-flat-button", attribute "aria-expanded" (Ui.boolAttribute open), onClick msg ]
        [ span [] [ text name ]
        , span [ attribute "aria-hidden" "true" ]
            [ text
                (if open then
                    "▾"

                 else
                    "▸"
                )
            ]
        ]


viewError : Model -> Html Msg
viewError model =
    Ui.maybeView model.error (\message -> div [ class "dg-panel dg-error", attribute "role" "alert" ] [ text message ])


{-| One Project, one question: is it still right? Its outcome, what got done since the last
review and what happens next come first; everything else is folded away.
-}
viewProject : Model -> Project -> Html Msg
viewProject model project =
    let
        members =
            reviewMembers model

        openActions =
            -- What can be done comes before what is only waited for.
            List.filter (\action -> ActionStatus.isOpen action.status) (reviewActions model)
                |> List.partition (\action -> action.status /= ActionStatus.Waiting)
                |> (\( doable, waiting ) -> Data.focusFirst doable ++ waiting)

        blockers =
            blockingProjects model

        look =
            Dict.get project.id model.looks |> Maybe.withDefault { reviewed = "", daysAgo = 0, done = [], imageUrl = "" }

        done =
            model.total - List.length model.queue - List.length model.later |> max 0
    in
    div [ class "dg-look" ]
        [ div [ class "dg-look-bar" ]
            [ span [ class "dg-look-count" ] [ text (String.fromInt done ++ " of " ++ String.fromInt model.total ++ " reviewed") ]
            , span [ class "dg-decide-progress", attribute "aria-hidden" "true" ]
                [ span [ class "dg-look-progress", style "width" (String.fromFloat (toFloat done / toFloat (max 1 model.total) * 100) ++ "%") ] [] ]
            , button [ class "dg-flat-button", onClick (Send IgnoreReply Command.LeaveReview) ] [ text "Enough for now" ]
            ]
        , div [ id "dg-look-page", class "dg-look-page" ]
            [ viewError model
            , div [ class "dg-look-head" ]
                [ if look.imageUrl == "" then
                    text ""

                  else
                    img [ class "dg-look-cover", src look.imageUrl, alt "" ] []
                , div []
                    [ h3 [ id "dg-look-title", class "dg-look-title", tabindex -1 ] [ text (Ui.plainTitle project.title) ]
                    , viewOutcome model project
                    ]
                ]
            , viewSince look
            , viewNext model project members openActions blockers
            , section [ class "dg-look-more" ]
                [ disclosure model.showDetails ToggleDetails "Sub-projects, Diary, files"
                , if model.showDetails then
                    viewDetails model project members

                  else
                    text ""
                ]
            ]
        , viewAnswers model blockers
        ]


viewOutcome : Model -> Project -> Html Msg
viewOutcome model project =
    if model.editingOutcome then
        div [ class "dg-look-outcome" ]
            [ Ui.labelled "Desired outcome"
                (textarea
                    [ id "dg-look-outcome"
                    , value model.desiredOutcome
                    , placeholder "What will be true when this Project is complete?"
                    , onInput OutcomeChanged
                    ]
                    []
                )
            , p [ class "dg-muted" ] [ text "Saved with your answer below. “Not now” leaves it as it was." ]
            ]

    else if model.reviewData == Nothing then
        text ""

    else if String.isEmpty (String.trim model.desiredOutcome) then
        div [ class "dg-look-outcome" ]
            [ span [ class "dg-muted" ] [ text "No desired outcome yet." ]
            , button [ class "dg-flat-button dg-look-link", onClick EditOutcome ] [ text "Add one" ]
            ]

    else
        div [ class "dg-look-outcome" ]
            [ Ui.srOnly "Desired outcome: "
            , node "dg-markdown"
                [ class "dg-outcome markdown-rendered"
                , attribute "data-markdown" model.desiredOutcome
                , attribute "data-source-path" project.file.path
                ]
                []
            , button [ class "dg-flat-button dg-look-link", onClick EditOutcome ] [ text "Edit", Ui.srOnly " the desired outcome" ]
            ]


{-| How many finished Actions are named before the rest is only counted.
-}
doneShown : Int
doneShown =
    5


viewSince : Look -> Html Msg
viewSince look =
    let
        rest =
            List.length look.done - doneShown
    in
    section []
        [ h4 []
            [ text
                (if look.reviewed == "" then
                    "Your first look at it"

                 else if look.daysAgo == 0 then
                    "Since you looked earlier today"

                 else
                    "Since you last looked, " ++ Ui.plural look.daysAgo "day" ++ " ago"
                )
            ]
        , if List.isEmpty look.done then
            p [ class "dg-muted" ]
                [ text
                    (if look.reviewed == "" then
                        "Nothing is done yet."

                     else
                        "Nothing got done."
                    )
                ]

          else
            ul [ class "dg-look-done" ]
                (List.map (\title -> li [] [ span [ attribute "aria-hidden" "true" ] [ text "✓" ], span [] [ text (Ui.plainTitle title) ] ]) (List.take doneShown look.done)
                    ++ andMore rest
                )
        ]


{-| The last line of a shortened list.
-}
andMore : Int -> List (Html Msg)
andMore rest =
    if rest > 0 then
        [ li [ class "dg-muted" ] [ text ("and " ++ String.fromInt rest ++ " more") ] ]

    else
        []


{-| How many open Actions are listed before "Change the next step" is needed for the rest.
-}
nextShown : Int
nextShown =
    5


viewNext : Model -> Project -> List Project -> List Action -> List Project -> Html Msg
viewNext model root members actions blockers =
    let
        rest =
            List.length actions - nextShown
    in
    section []
        [ h4 []
            [ text
                (if List.isEmpty blockers then
                    "What happens next"

                 else
                    "What happens next?"
                )
            ]
        , if model.changing then
            div [ class "dg-action-rows" ] (List.map (viewActionRow model) actions)

          else
            ul [ class "dg-look-next" ]
                (List.map (viewNextStep model root) (List.take nextShown actions)
                    ++ andMore rest
                )
        , case blockers of
            [] ->
                if List.isEmpty actions && not model.changing then
                    p [ class "dg-muted" ] [ text "Nothing is open." ]

                else
                    text ""

            [ only ] ->
                p [ class "dg-muted" ]
                    [ text
                        (if only.id == root.id then
                            "Nothing is planned. What is the smallest step?"

                         else
                            "Nothing is planned for “" ++ Ui.plainTitle (relativeLabel model root only) ++ "”. What is the smallest step?"
                        )
                    ]

            _ ->
                p [ class "dg-muted" ]
                    [ text ("Nothing is planned for " ++ String.join ", " (List.map (\project -> "“" ++ Ui.plainTitle (relativeLabel model root project) ++ "”") blockers) ++ ". What is the smallest step for each?") ]
        , if model.changing || not (List.isEmpty blockers) then
            viewCapture model members

          else
            text ""
        ]


viewNextStep : Model -> Project -> Action -> Html Msg
viewNextStep model root action =
    let
        place =
            action.projectId
                |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects)
                |> Maybe.andThen
                    (\project ->
                        if project.id == root.id then
                            Nothing

                        else
                            Just (Ui.plainTitle (relativeLabel model root project))
                    )

        waiting =
            if action.status == ActionStatus.Waiting then
                Just
                    (case action.waitingSince of
                        Just since ->
                            "Waiting since " ++ Date.display since

                        Nothing ->
                            "Waiting"
                    )

            else
                Nothing

        facts =
            List.filterMap identity
                [ waiting
                , Data.scheduleText model.snapshot.today action
                , action.context
                , Maybe.map (\due -> "Due " ++ Date.display due) action.due
                , Ui.openFor { suggest = True } action
                , place
                ]
    in
    li []
        [ button [ class "dg-flat-button", onClick (Send IgnoreReply (Command.EditActionModal action.id)) ] [ text (Ui.plainTitle action.title) ]
        , span [ class "dg-look-facts" ] [ text (String.join ", " facts) ]
        ]


viewCapture : Model -> List Project -> Html Msg
viewCapture model members =
    div [ class "dg-look-capture" ]
        [ Ui.labelled "Next step"
            (input
                [ id "dg-look-step"
                , type_ "text"
                , value model.actionTitle
                , placeholder "Something you can do in one go"
                , onInput ActionTitleChanged
                , Ui.onEnter { enter = AddActionNow, ignore = NoOp }
                ]
                []
            )
        , if List.length members > 1 then
            Picker.view (projectPicker model) (projectSuggestions model) model.project

          else
            text ""
        , Picker.view (contextPicker model) (contextSuggestions model) model.context
        , if model.changing then
            Picker.view modePicker (modeSuggestions model) model.mode

          else
            text ""
        , if model.changing && List.isEmpty (blockingProjects model) then
            button [ disabled (capture model == Nothing || model.saving), onClick AddActionNow ] [ text "Add" ]

          else
            text ""
        ]


viewAnswers : Model -> List Project -> Html Msg
viewAnswers model blockers =
    div [ class "dg-look-answers" ]
        [ if List.isEmpty blockers then
            button [ id "dg-look-main", class "mod-cta", disabled model.saving, onClick CompleteReview ] [ text "Still right" ]

          else
            button [ id "dg-look-main", class "mod-cta", disabled ((capture model == Nothing && not (needsContext model)) || model.saving), onClick AddActionNow ]
                [ text
                    (if needsContext model then
                        "Choose a context"

                     else if List.length blockers == 1 then
                        "Add it and continue"

                     else
                        "Add it"
                    )
                ]
        , if model.changing || not (List.isEmpty blockers) then
            text ""

          else
            button [ disabled model.saving, onClick ChangeNextStep ] [ text "Change the next step" ]
        , div [ class "dg-look-others" ]
            [ button [ disabled model.saving, onClick MoveToSomeday ] [ text "Someday/Maybe" ]
            , button [ disabled model.saving, onClick CompleteProject ] [ text "Completed" ]
            , button [ disabled model.saving, onClick NotNow ] [ text "Not now" ]
            ]
        ]


{-| What the review rarely needs: the tree, the pulse and Diary, the files, and deleting.
-}
viewDetails : Model -> Project -> List Project -> Html Msg
viewDetails model project members =
    let
        actions =
            reviewActions model

        doneActions =
            List.filter (\action -> action.status == ActionStatus.Done) actions

        supportFiles =
            members |> List.map (\item -> Dict.get item.id model.supportCounts |> Maybe.withDefault 0) |> List.sum
    in
    div [ class "dg-look-details" ]
        [ viewTree model project (List.filter (\item -> item.id /= project.id) members) actions
        , viewPulse model
        , viewDiary model
        , viewStats doneActions supportFiles
        , div [ class "dg-look-detail-steps" ]
            [ button [ onClick (Send IgnoreReply (Command.ShowProject project.id)) ] [ text "Open the Project page" ]
            , button [ class "dg-flat-button dg-quiet-danger", disabled model.saving, onClick DeleteProject ] [ text "Delete Project…" ]
            ]
        ]


viewTree : Model -> Project -> List Project -> List Action -> Html Msg
viewTree model root subprojects actions =
    let
        ( completed, current ) =
            List.partition (\project -> project.status == ProjectStatus.Completed) subprojects
    in
    section [ class "dg-review-panel dg-review-tree-panel" ]
        [ div [ class "dg-review-panel-heading dg-review-panel-heading-row" ]
            [ span [ class "dg-review-panel-icon" ] [ text "⌘" ]
            , div [] [ h3 [] [ text "Project tree" ], p [] [ text "Reviewed together as one outcome hierarchy." ] ]
            , span [ class "dg-review-count" ] [ text (String.fromInt (List.length subprojects)) ]
            , button [ class "dg-review-tree-add", onClick (Send IgnoreReply (Command.NewProjectModal (Just root.id) ProjectStatus.Active)) ] [ text "New sub-project" ]
            ]
        , if List.isEmpty current then
            div [ class "dg-review-tree-empty" ]
                [ text
                    (if List.isEmpty completed then
                        "No sub-projects yet."

                     else
                        "No sub-projects still open."
                    )
                ]

          else
            -- One group per status, in the board's order; each keeps the tree's order inside.
            div []
                (ProjectStatus.all
                    |> List.filter ((/=) ProjectStatus.Completed)
                    |> List.filterMap
                        (\status ->
                            case List.filter (\project -> project.status == status) current of
                                [] ->
                                    Nothing

                                group ->
                                    Just
                                        (div [ class "dg-review-tree-group" ]
                                            [ h4 []
                                                [ span [] [ text (ProjectStatus.label status) ]
                                                , span [ class "dg-review-count" ] [ text (String.fromInt (List.length group)) ]
                                                ]
                                            , div [ class "dg-review-tree-list" ] (List.map (viewTreeRow model root actions) group)
                                            ]
                                        )
                        )
                )

        -- What is finished stays in reach, below and folded, so it doesn't crowd what is still open.
        , if List.isEmpty completed then
            text ""

          else
            div [ class "dg-review-tree-completed" ]
                [ h4 []
                    [ button
                        [ class "dg-disclosure dg-flat-button"
                        , attribute "aria-expanded" (Ui.boolAttribute model.showCompleted)
                        , onClick ToggleCompleted
                        ]
                        [ span []
                            [ text
                                ((if model.showCompleted then
                                    "▾"

                                  else
                                    "▸"
                                 )
                                    ++ " Completed sub-projects"
                                )
                            ]
                        , span [ class "dg-review-count" ] [ text (String.fromInt (List.length completed)) ]
                        ]
                    ]
                , if model.showCompleted then
                    div [ class "dg-review-tree-list" ] (List.map (viewTreeRow model root actions) completed)

                  else
                    text ""
                ]
        ]


viewTreeRow : Model -> Project -> List Action -> Project -> Html Msg
viewTreeRow model root actions project =
    let
        projectActions =
            List.filter (\action -> action.projectId == Just project.id && ActionStatus.isOpen action.status) actions

        nextCount =
            List.filter (\action -> action.status == ActionStatus.Next) projectActions |> List.length
    in
    div []
        [ button
            [ class "dg-flat-button"
            , onClick (Send IgnoreReply (Command.ShowProject project.id))
            ]
            [ text (relativeLabel model root project) ]
        , span [] [ text (String.fromInt (List.length projectActions) ++ " open · " ++ String.fromInt nextCount ++ " next") ]
        , if needsAction model project then
            strong [] [ text "No Next Action" ]

          else
            text ""
        , div [ class "dg-review-row-actions" ]
            [ if project.status == ProjectStatus.Backlog then
                -- The review is where planned work gets pulled in.
                button
                    [ class "dg-review-activate dg-flat-button"
                    , onClick (Send IgnoreReply (Command.SetProjectStatus project.id ProjectStatus.Active))
                    ]
                    [ text "Activate" ]

              else
                text ""
            , if List.member project.status [ ProjectStatus.Active, ProjectStatus.Backlog, ProjectStatus.Someday ] then
                -- The host checks its sub-projects first and offers Undo.
                button
                    [ class "dg-review-activate dg-flat-button"
                    , onClick (Send IgnoreReply (Command.SetProjectStatus project.id ProjectStatus.Completed))
                    ]
                    (Ui.iconLabel "✓ Complete" ("Complete " ++ project.title))

              else
                text ""
            ]
        ]


viewPulse : Model -> Html Msg
viewPulse model =
    let
        emojis =
            [ ( "👍", "no progress, but looks good" )
            , ( "🌱", "slow progress" )
            , ( "🛠️", "progress" )
            , ( "🚀", "great progress" )
            , ( "😰", "fear" )
            , ( "😴", "indifference" )
            , ( "😖", "stuck" )
            ]
    in
    div [ class "dg-review-panel dg-review-pulse-panel" ]
        [ panelHeading "◉" "Project pulse" "Capture the current texture of the work."
        , div [ class "dg-emoji-row" ]
            (List.map
                (\( emoji, description ) ->
                    button
                        [ onClick (AddDiaryText (emoji ++ " " ++ description)) ]
                        (Ui.iconLabel emoji description)
                )
                emojis
            )
        , div [ class "dg-inline-form" ]
            [ input
                [ value model.diaryInput
                , placeholder "Write a diary entry…"
                , onInput DiaryChanged
                , Ui.onEnter { enter = AddDiaryText model.diaryInput, ignore = NoOp }
                ]
                []
            , button [ disabled (String.isEmpty (String.trim model.diaryInput)), onClick (AddDiaryText model.diaryInput) ] [ text "Add" ]
            ]
        ]


viewActionRow : Model -> Action -> Html Msg
viewActionRow model action =
    let
        starred =
            action.focus && action.status /= ActionStatus.Done
    in
    div [ classList [ ( "dg-action-row", True ), ( "dg-in-focus", Data.inFocus action ) ] ]
        [ input
            [ class "dg-action-row-checkbox"
            , type_ "checkbox"
            , checked (action.status == ActionStatus.Done)
            , onCheck (\done -> Send IgnoreReply (Command.SetActionStatus action.id (completionStatus done)))
            ]
            []
        , div [ class "dg-action-row-main" ]
            [ div [ class "dg-title-line" ]
                [ button [ class "dg-action-row-title dg-flat-button", onClick (Send IgnoreReply (Command.EditActionModal action.id)) ] [ text action.title ]
                , Ui.focusBadge starred
                ]
            , Ui.maybeView action.projectId
                (\projectId ->
                    case Data.findProject projectId model.snapshot.projects of
                        Just project ->
                            span [ class "dg-action-row-project" ]
                                (Ui.projectLines (Hierarchy.lineage model.snapshot.projects project))

                        Nothing ->
                            span [ class "dg-action-row-project dg-missing" ] [ text "Missing Project" ]
                )
            , div [ class "dg-action-row-meta" ]
                (Ui.maybeList action.context (\context -> span [] (Ui.contextLabel context))
                    ++ Ui.maybeList (Data.scheduleText model.snapshot.today action) (\schedule -> span [ class "dg-action-schedule" ] [ span [ attribute "aria-hidden" "true" ] [ text "🗓 " ], text schedule ])
                    ++ Ui.maybeList action.mode Mode.badge
                    ++ Ui.maybeList action.energy Energy.badge
                    ++ Ui.maybeList action.estimate Estimate.badge
                    ++ Ui.maybeList action.due (\due -> span [] [ text ("Due " ++ Date.display due) ])
                    ++ Ui.maybeList (Ui.openFor { suggest = True } action) (\age -> span [] [ text age ])
                )
            ]
        , div [ class "dg-action-row-actions" ]
            [ button [ class "dg-action-row-edit dg-flat-button", onClick (Send IgnoreReply (Command.OpenFile action.file.path)) ] [ text "Note" ]
            , button [ class "dg-action-row-delete dg-flat-button", onClick (Send IgnoreReply (Command.TrashAction action.id)) ] [ text "Delete" ]
            ]
        ]


completionStatus : Bool -> ActionStatus.ActionStatus
completionStatus done =
    if done then
        ActionStatus.Done

    else
        ActionStatus.Next


viewDiary : Model -> Html Msg
viewDiary model =
    let
        entries =
            Maybe.map .diary model.reviewData |> Maybe.withDefault []
    in
    div [ class "dg-review-panel dg-review-diary-panel" ]
        [ div [ class "dg-review-panel-heading dg-review-panel-heading-row" ]
            [ span [ class "dg-review-panel-icon" ] [ text "≡" ]
            , div [] [ h3 [] [ text "Diary" ], p [] [ text "Recent observations and decisions." ] ]
            , span [ class "dg-review-count" ] [ text (String.fromInt (List.length entries)) ]
            ]
        , div [ class "dg-diary-list" ]
            (if List.isEmpty entries then
                [ span [ class "dg-muted" ] [ text "No entries yet." ] ]

             else
                List.map (\entry -> div [] [ span [] [ text (Date.display entry.timestamp) ], p [] [ text entry.body ] ]) entries
            )
        ]


viewStats : List Action -> Int -> Html Msg
viewStats doneActions supportFiles =
    div [ class "dg-review-panel dg-review-stats" ]
        [ panelHeading "◇" "Project material" "A quick inventory before moving on."
        , div [ class "dg-review-stat-grid" ]
            [ div [] [ strong [] [ text (String.fromInt (List.length doneActions)) ], span [] [ text (Ui.plural (List.length doneActions) "completed Action") ] ]
            , div [] [ strong [] [ text (String.fromInt supportFiles) ], span [] [ text (Ui.plural supportFiles "support file") ] ]
            ]
        ]


panelHeading : String -> String -> String -> Html Msg
panelHeading icon heading description =
    div [ class "dg-review-panel-heading" ]
        [ span [ class "dg-review-panel-icon" ] [ text icon ]
        , div [] [ h3 [] [ text heading ], p [] [ text description ] ]
        ]



-- PICKERS


projectPicker : Model -> Picker.Config Project Msg
projectPicker model =
    Picker.config
        { placeholder = "Project"
        , label = projectLabel model
        , hint = always Nothing
        , tag = ProjectPicker
        }


contextPicker : Model -> Picker.Config String Msg
contextPicker _ =
    Picker.config
        { placeholder = "Context"
        , label = identity
        , hint = always Nothing
        , tag = ContextPicker
        }
        |> Picker.withInputId "dg-look-context"


modePicker : Picker.Config String Msg
modePicker =
    Picker.config
        { placeholder = "Mode (optional)"
        , label = identity
        , hint = always Nothing
        , tag = ModePicker
        }


{-| Only the Projects in the tree under review can receive a captured Action.
-}
projectSuggestions : Model -> List Project
projectSuggestions model =
    let
        known =
            Hierarchy.paths model.snapshot.projects
    in
    reviewMembers model
        |> List.filter (\project -> Ui.matches model.project.query [ (Hierarchy.pathOf known project).breadcrumb ])
        |> List.take 8


contextSuggestions : Model -> List String
contextSuggestions model =
    Data.contexts model.snapshot.actions
        |> List.filter (\candidate -> Ui.matches model.context.query [ candidate ])
        |> List.take 8


modeSuggestions : Model -> List String
modeSuggestions model =
    Data.modes model.snapshot.actions
        |> List.filter (\candidate -> Ui.matches model.mode.query [ candidate ])
        |> List.take 8


projectLabel : Model -> Project -> String
projectLabel model project =
    Hierarchy.breadcrumb model.snapshot.projects project



-- QUERIES


{-| The Action the capture row would create, once it names all three required parts.
The mode is optional.
-}
capture : Model -> Maybe { title : String, projectId : ProjectId, context : String, mode : String }
capture model =
    case ( String.trim model.actionTitle, Picker.selection model.project, Picker.query model.context ) of
        ( "", _, _ ) ->
            Nothing

        ( _, Nothing, _ ) ->
            Nothing

        ( _, _, "" ) ->
            Nothing

        ( actionTitle, Just project, context ) ->
            Just { title = actionTitle, projectId = project.id, context = context, mode = String.trim (Picker.query model.mode) }


{-| A step that only lacks its context. On a phone that field can be out of sight, so the
button leads there instead of staying dead.
-}
needsContext : Model -> Bool
needsContext model =
    not model.saving && String.trim model.actionTitle /= "" && Picker.selection model.project /= Nothing && Picker.query model.context == ""


{-| Open Actions without a Project, including those whose Project is gone.
-}
looseActions : Model -> List Action
looseActions model =
    List.filter
        (\action ->
            ActionStatus.isOpen action.status
                && (case action.projectId of
                        Nothing ->
                            True

                        Just projectId ->
                            Data.findProject projectId model.snapshot.projects == Nothing
                   )
        )
        model.snapshot.actions


currentProject : Model -> Maybe Project
currentProject model =
    List.head model.queue |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects)


{-| The Desired outcome to save with a decision: `Nothing` until the note's own text
was loaded, so an empty field never replaces an outcome nobody has seen.
-}
loadedOutcome : Project -> Model -> Maybe String
loadedOutcome project model =
    if Maybe.map .projectId model.reviewData == Just project.id then
        Just model.desiredOutcome

    else
        Nothing


reviewMembers : Model -> List Project
reviewMembers model =
    case currentProject model of
        Nothing ->
            []

        Just root ->
            model.snapshot.projects
                |> List.filter (\project -> project.id == root.id || Hierarchy.isDescendantOf root.id model.snapshot.projects project)
                |> List.sortBy (Hierarchy.breadcrumb model.snapshot.projects)


reviewActions : Model -> List Action
reviewActions model =
    let
        ids =
            reviewMembers model |> List.map .id |> Set.fromList
    in
    List.filter (\action -> Maybe.map (\id -> Set.member id ids) action.projectId |> Maybe.withDefault False) model.snapshot.actions


missingNextProjects : Model -> List Project
missingNextProjects model =
    reviewMembers model |> List.filter (needsAction model)


needsAction : Model -> Project -> Bool
needsAction model project =
    Set.member project.id model.health.needsAction


{-| The active Projects that still have to name a Next Action before the tree can
be marked reviewed, as the host's review gate decided.
-}
blockingProjects : Model -> List Project
blockingProjects model =
    case currentProject model of
        Nothing ->
            []

        Just root ->
            Dict.get root.id model.health.blockers
                |> Maybe.withDefault []
                |> List.filterMap (\projectId -> Data.findProject projectId model.snapshot.projects)


relativeLabel : Model -> Project -> Project -> String
relativeLabel model root project =
    let
        relative =
            Hierarchy.breadcrumb model.snapshot.projects project
                |> String.split Hierarchy.separator
                |> List.drop 1
                |> String.join Hierarchy.separator
    in
    if String.isEmpty relative then
        project.title

    else
        relative


activeProjectIds : Model -> List ProjectId
activeProjectIds model =
    reviewMembers model |> List.filter (\project -> project.status == ProjectStatus.Active) |> List.map .id




-- DECODING


flagsDecoder : Decoder Flags
flagsDecoder =
    Decode.map7 Flags
        (Decode.field "snapshot" Data.snapshotDecoder)
        queueDecoder
        (Decode.field "health" healthDecoder)
        looksDecoder
        (Decode.field "supportCounts" (Decode.list supportCountDecoder))
        (Decode.field "isMobile" Decode.bool)
        (Decode.field "overview" overviewDecoder)


overviewDecoder : Decoder Overview
overviewDecoder =
    Decode.map4 Overview
        (Decode.field "due" Decode.bool)
        (Decode.field "projects"
            (Decode.list
                (Decode.map7 OverviewProject
                    (Decode.field "id" Decode.string)
                    (Decode.field "title" Decode.string)
                    (Decode.field "area" Decode.string)
                    (Decode.field "next" Decode.string)
                    (Decode.field "quietWeeks" Decode.int)
                    (Decode.field "imageUrl" Decode.string)
                    (Decode.field "focus" Decode.bool)
                )
            )
        )
        (Decode.field "added" Decode.int)
        (Decode.field "completed" Decode.int)


queueDecoder : Decoder Queue
queueDecoder =
    Decode.map3 Queue
        (Decode.field "queue" (Decode.list Decode.string))
        (Decode.field "later" (Decode.list Decode.string))
        (Decode.field "total" Decode.int)


looksDecoder : Decoder Looks
looksDecoder =
    Decode.map2 Looks
        (Decode.field "looks"
            (Decode.list
                (Decode.map2 Tuple.pair
                    (Decode.field "projectId" Decode.string)
                    (Decode.map4 Look
                        (Decode.field "reviewed" Decode.string)
                        (Decode.field "daysAgo" Decode.int)
                        (Decode.field "done" (Decode.list Decode.string))
                        (Decode.field "imageUrl" Decode.string)
                    )
                )
            )
            |> Decode.map Dict.fromList
        )
        (Decode.field "nextDue" Decode.string)


healthDecoder : Decoder Health
healthDecoder =
    Decode.map2 Health
        (Decode.field "needsAction" (Decode.list Decode.string) |> Decode.map Set.fromList)
        (Decode.field "blockers"
            (Decode.list
                (Decode.map2 Tuple.pair
                    (Decode.field "projectId" Decode.string)
                    (Decode.field "blockerIds" (Decode.list Decode.string))
                )
            )
            |> Decode.map Dict.fromList
        )


supportCountDecoder : Decoder SupportCount
supportCountDecoder =
    Decode.map2 SupportCount (Decode.field "projectId" Decode.string) (Decode.field "count" Decode.int)


diaryDecoder : Decoder DiaryEntry
diaryDecoder =
    Decode.map2 DiaryEntry
        (Decode.oneOf [ Decode.field "timestamp" Decode.string, Decode.succeed "" ])
        (Decode.field "text" Decode.string)


reviewDataDecoder : Decoder ReviewData
reviewDataDecoder =
    Decode.map3 ReviewData
        (Decode.field "projectId" Decode.string)
        (Decode.field "desiredOutcome" Decode.string)
        (Decode.field "diary" (Decode.list diaryDecoder))


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "snapshot" ->
                        Decode.map SnapshotEvent (Decode.field "snapshot" Data.snapshotDecoder)

                    "review-project-data" ->
                        Decode.map ReviewDataEvent (Decode.field "data" reviewDataDecoder)

                    "support-counts" ->
                        Decode.map SupportCountsEvent (Decode.field "counts" (Decode.list supportCountDecoder))

                    "review-health" ->
                        Decode.map HealthEvent (Decode.field "health" healthDecoder)

                    "review-queue" ->
                        Decode.map QueueEvent queueDecoder

                    "review-looks" ->
                        Decode.map LooksEvent looksDecoder

                    "review-overview" ->
                        Decode.map OverviewEvent overviewDecoder

                    "show-overview" ->
                        Decode.map ShowOverviewEvent (Decode.field "shown" Decode.bool)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )


emptyModel : Maybe String -> Model
emptyModel error =
    { snapshot = Data.empty
    , queue = []
    , later = []
    , total = 0
    , looks = Dict.empty
    , nextDue = ""
    , isMobile = False
    , health = { needsAction = Set.empty, blockers = Dict.empty }
    , supportCounts = Dict.empty
    , reviewData = Nothing
    , desiredOutcome = ""
    , diaryInput = ""
    , actionTitle = ""
    , project = Picker.init "" Nothing
    , context = Picker.init "" Nothing
    , mode = Picker.init "" Nothing
    , changing = False
    , showDetails = False
    , showLoose = False
    , editingOutcome = False
    , ready = True
    , asked = 0
    , requests = Host.noRequests
    , saving = False
    , error = error
    , showCompleted = False
    , overview = { due = False, projects = [], added = 0, completed = 0 }
    , overviewAsked = False
    , parked = Set.empty
    , moved = []
    , missing = ""
    , captured = ""
    }
