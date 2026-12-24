port module Brainstorm exposing (main)

import Browser
import Browser.Dom
import Gtd.ActionStatus as ActionStatus
import Gtd.Command.Brainstorm as Command exposing (Command)
import Gtd.Data as Data exposing (Action, Project, Snapshot)
import Gtd.Id exposing (ActionId, ProjectId)
import Gtd.Plan as Plan
import Gtd.ProjectStatus as ProjectStatus
import Gtd.Support as Support
import Kit.Date as Date
import Kit.Host as Host exposing (Requests)
import Kit.Ui as Ui
import Html exposing (Html, button, div, h2, h3, h4, header, img, input, label, li, p, section, small, span, strong, text, textarea, ul)
import Html.Attributes exposing (alt, attribute, autofocus, class, classList, disabled, for, id, placeholder, src, title, value)
import Html.Events exposing (custom, on, onClick, onInput)
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Task
import Time


port brainstormToHost : Encode.Value -> Cmd msg


port brainstormFromHost : (Decode.Value -> msg) -> Sub msg


{-| Five minutes is the whole point of the exercise: long enough to get past the
obvious answers, short enough to stay divergent.
-}
sessionSeconds : Int
sessionSeconds =
    300


{-| What is being brainstormed. A topic session remembers the Action it suspended,
so abandoning the topic returns to exactly where the session started. A Project
session plans a Project: its Purpose, Desired outcome and ideas, which the Project
page then organises.
-}
type Session
    = TaskSession ActionId
    | TopicSession { topic : String }
    | ProjectSession ProjectId


type alias DiaryEntry =
    { timestamp : String, body : String }


type alias ProjectDetail =
    { projectId : ProjectId
    , purpose : String
    , desiredOutcome : String
    , diary : List DiaryEntry
    , material : Support.Material

    -- Ideas still to organise from earlier plans, and the later steps of the plans in its tree.
    , ideas : List Plan.Source
    , steps : List { projectId : ProjectId, path : String, text : String }
    }


{-| The steps of a session: writing ideas, giving each its place, choosing what happens first.
-}
type Page
    = Ideas
    | Organise
    | NextActions


{-| What a host reply should finish.
-}
type Pending
    = IgnoreReply
    | ApplyWords
    | FinishSave
    | ReadSupport ProjectId String
    | OpenNewSupportNote ProjectId
      -- The partner's answer, for the partner generation that asked.
    | PartnerReply Int
      -- The vault's material, for the session that asked; a late answer for another is dropped.
    | ApplyMaterial (Maybe Session)


{-| The local model as a brainstorming partner (see `src/domain/brainstorm-partner.ts`).
It is asked when the person pauses after writing something new, and at least every
`partnerEvery` seconds, while the five minutes run. What it offers waits beside the
ideas until it is added or dismissed; only what is added is saved.
-}
type alias Partner =
    { on : Bool
    , asking : Bool

    -- Bumped when the session changes or the partner stops, so a late answer is dropped.
    , generation : Int
    , ideas : List String
    , considerations : List String

    -- Everything offered this session, so it isn't offered again.
    , offered : List String

    -- The ideas as they were when last asked.
    , askedWith : String
    , sinceReply : Int
    , quietFor : Int
    , problem : Maybe String
    }


idlePartner : Int -> Partner
idlePartner generation =
    { on = False
    , asking = False
    , generation = generation
    , ideas = []
    , considerations = []
    , offered = []
    , askedWith = ""
    , sinceReply = 0
    , quietFor = 0
    , problem = Nothing
    }


{-| Seconds of calm after writing before the partner is asked again.
-}
partnerPause : Int
partnerPause =
    4


{-| The fewest seconds between answers, and the most while nothing new is written.
-}
partnerSoonest : Int
partnerSoonest =
    15


partnerEvery : Int
partnerEvery =
    45


{-| What Change topic set aside, so one slip does not cost a session.
-}
type alias SetAside =
    { session : Maybe Session
    , topicDraft : String
    , purpose : String
    , desiredOutcome : String
    , ideas : String
    , seconds : Int
    , page : Page
    , plan : Maybe Plan.Model
    }


type alias Model =
    { snapshot : Snapshot
    , session : Maybe Session
    , setAside : Maybe SetAside
    , topicDraft : String
    , purpose : String
    , desiredOutcome : String
    , ideas : String
    , projectDetail : Maybe ProjectDetail
    , support : Support.State
    , showAllDiary : Bool
    , words : List String
    , seconds : Int

    -- The five minutes run from the first thing written, or from the button.
    , timerStarted : Bool
    , selectionStart : Int
    , selectionEnd : Int
    , requests : Requests Pending
    , saving : Bool
    , error : Maybe String

    -- The tab was closed: timers off (see `Host.isClosing`).
    , closed : Bool
    , partnerAvailable : Bool
    , partner : Partner

    -- Images from the inspiration folder, one shown at a time and cycled every three minutes.
    , inspirations : List String
    , inspiration : Int
    , inspirationShown : Int

    -- Where "Surprise me" picks next; starts random and moves on with each press.
    , surprise : Int

    -- Stimuli: which question and which Project to combine with (indexes that move on), seconds
    -- since anything was written (a pause brings new ones), and what the vault offers this session.
    , question : Int
    , crossover : Int
    , stalledFor : Int
    , material : Maybe Material

    -- Where the session is, and the plan being made from its ideas once Organise was opened.
    , page : Page
    , plan : Maybe Plan.Model

    -- Shortcuts are shown with ⌘ on Apple devices and Ctrl elsewhere.
    , mac : Bool
    , touch : Bool
    }


{-| Images and a note excerpt from the vault for a session (`brainstorm-material`).
-}
type alias Material =
    { images : List String, excerpt : Maybe Excerpt }


type alias Excerpt =
    { title : String, text : String, fromProject : Bool }


type Msg
    = GotHost Decode.Value
    | Tick Time.Posix
    | TopicChanged String
    | StartTopic
    | AbandonTopic
    | StartAction ActionId
    | Surprise
    | NextQuestion
    | NextCrossover
    | AnotherExcerpt
    | ShufflePrompts
    | RestoreSetAside
    | DismissSetAside
    | PurposeChanged String
    | OutcomeChanged String
    | IdeasChanged String
    | IdeasSelected Int Int
    | InsertWord String
    | Save
    | StartPartner
    | StopPartner
    | AskPartner
    | AddSuggestion String
    | DismissSuggestion String
    | ToggleAllDiary
    | SupportMsg Support.Msg
    | NextInspiration
    | StartTimer
    | Focused
    | GoTo Page
    | Forward
    | PlanMsg Plan.Msg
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
                    Sub.batch [ brainstormFromHost GotHost, Time.every 1000 Tick ]
        , view = view
        }


type alias Flags =
    { snapshot : Snapshot, words : List String, randomIndex : Int, partner : Bool, inspirations : List String, mac : Bool, touch : Bool }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    case Decode.decodeValue flagsDecoder flags of
        Ok decoded ->
            -- It opens on the list of topics: which one fits is the person's choice ("Surprise me" is there for the rest).
            ( emptyModel decoded.snapshot decoded.words Nothing
                |> (\model ->
                        { model
                            | partnerAvailable = decoded.partner
                            , inspirations = decoded.inspirations
                            , mac = decoded.mac
                            , touch = decoded.touch

                            -- A different image to start with each time the view opens.
                            , inspiration = modBy (max 1 (List.length decoded.inspirations)) decoded.randomIndex
                            , surprise = decoded.randomIndex
                            , question = decoded.randomIndex
                            , crossover = decoded.randomIndex
                        }
                   )
            , Cmd.none
            )

        Err error ->
            ( { blankModel | error = Just (Decode.errorToString error) }, Cmd.none )


emptyModel : Snapshot -> List String -> Maybe Session -> Model
emptyModel snapshot words session =
    { snapshot = snapshot
    , session = session
    , setAside = Nothing
    , topicDraft = ""
    , purpose = ""
    , desiredOutcome = ""
    , ideas = ""
    , projectDetail = Nothing
    , support = Support.init
    , showAllDiary = False
    , words = words
    , seconds = sessionSeconds
    , timerStarted = False
    , selectionStart = 0
    , selectionEnd = 0
    , requests = Host.noRequests
    , saving = False
    , error = Nothing
    , closed = False
    , partnerAvailable = False
    , partner = idlePartner 0
    , inspirations = []
    , inspiration = 0
    , inspirationShown = 0
    , surprise = 0
    , question = 0
    , crossover = 0
    , stalledFor = 0
    , material = Nothing
    , page = Ideas
    , plan = Nothing
    , mac = False
    , touch = False
    }


blankModel : Model
blankModel =
    emptyModel Data.empty [] Nothing


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            if Host.isClosing value then
                ( { model | closed = True }, Cmd.none )

            else
                receiveHost value model

        Tick _ ->
            -- The timer, the prompts and the partner are for writing ideas; they rest while the plan is made.
            if model.session == Nothing || model.page /= Ideas then
                ( model, Cmd.none )

            else
                let
                    ( nudged, nudgeCmd ) =
                        stallTick
                            (inspirationTick
                                (if model.timerStarted then
                                    { model | seconds = max 0 (model.seconds - 1) }

                                 else
                                    model
                                )
                            )

                    ( next, partnerCmd ) =
                        partnerTick nudged
                in
                ( next, Cmd.batch [ nudgeCmd, partnerCmd ] )

        StartTimer ->
            ( { model | timerStarted = True, stalledFor = 0 }, Cmd.none )

        Focused ->
            ( model, Cmd.none )

        TopicChanged topic ->
            ( { model | topicDraft = topic }, Cmd.none )

        StartTopic ->
            if String.isEmpty (String.trim model.topicDraft) then
                ( model, Cmd.none )

            else
                newSession
                    { model
                        | session = Just (TopicSession { topic = String.trim model.topicDraft })
                        , setAside = setAside model
                    }

        -- Back to the list of topics; whatever was written is set aside with Undo.
        AbandonTopic ->
            loadProjectDetail
                { model
                    | session = Nothing
                    , partner = idlePartner (model.partner.generation + 1)
                    , setAside = setAside model
                    , topicDraft = ""
                    , ideas = ""
                    , purpose = ""
                    , desiredOutcome = ""
                    , projectDetail = Nothing
                    , support = Support.init
                    , showAllDiary = False
                    , seconds = sessionSeconds
                    , timerStarted = False
                    , page = Ideas
                    , plan = Nothing
                }

        StartAction actionId ->
            newSession { model | session = Just (TaskSession actionId), setAside = setAside model }

        Surprise ->
            let
                available =
                    candidates model.snapshot
            in
            case itemAt (modBy (max 1 (List.length available)) model.surprise) available of
                Just action ->
                    -- A step that shares no factor with most list lengths, so presses wander the list.
                    newSession { model | session = Just (TaskSession action.id), setAside = setAside model, surprise = model.surprise + 7 }

                Nothing ->
                    ( model, Cmd.none )

        RestoreSetAside ->
            case model.setAside of
                Just saved ->
                    restoreSession
                        { model
                            | session = saved.session
                            , topicDraft = saved.topicDraft
                            , purpose = saved.purpose
                            , desiredOutcome = saved.desiredOutcome
                            , ideas = saved.ideas
                            , projectDetail = Nothing
                            , support = Support.init
                            , showAllDiary = False
                            , seconds = saved.seconds
                            , timerStarted = saved.seconds < sessionSeconds
                            , selectionStart = String.length saved.ideas
                            , selectionEnd = String.length saved.ideas
                            , setAside = Nothing
                            , page = saved.page
                            , plan = saved.plan
                        }

                Nothing ->
                    ( model, Cmd.none )

        DismissSetAside ->
            ( { model | setAside = Nothing }, Cmd.none )

        ShufflePrompts ->
            send ApplyWords Command.ShuffleBrainstormWords model

        OutcomeChanged outcome ->
            ( { model | desiredOutcome = outcome, timerStarted = True, stalledFor = 0 }, Cmd.none )

        PurposeChanged purpose ->
            ( { model | purpose = purpose, timerStarted = True, stalledFor = 0 }, Cmd.none )

        IdeasChanged ideas ->
            let
                partner =
                    model.partner
            in
            ( { model
                | ideas = ideas
                , timerStarted = True, stalledFor = 0
                , selectionStart = String.length ideas
                , selectionEnd = String.length ideas
                , partner = { partner | quietFor = 0 }
              }
            , Cmd.none
            )

        IdeasSelected start end ->
            ( { model | selectionStart = start, selectionEnd = end }, Cmd.none )

        InsertWord word ->
            insertWord word model

        Save ->
            save model

        StartPartner ->
            let
                partner =
                    model.partner
            in
            askPartner { model | partner = { partner | on = True, problem = Nothing } }

        StopPartner ->
            let
                partner =
                    model.partner
            in
            -- What it offered stays to be added; a question still out is dropped.
            ( { model | partner = { partner | on = False, asking = False, generation = partner.generation + 1 } }, Cmd.none )

        AskPartner ->
            askPartner model

        AddSuggestion suggestion ->
            let
                partner =
                    model.partner

                separator =
                    if String.isEmpty model.ideas || String.endsWith "\n" model.ideas then
                        ""

                    else
                        "\n"

                ideas =
                    model.ideas ++ separator ++ suggestion
            in
            ( { model
                | ideas = ideas
                , timerStarted = True, stalledFor = 0
                , selectionStart = String.length ideas
                , selectionEnd = String.length ideas
                , partner = withoutSuggestion suggestion partner
              }
            , Cmd.none
            )

        DismissSuggestion suggestion ->
            ( { model | partner = withoutSuggestion suggestion model.partner }, Cmd.none )

        ToggleAllDiary ->
            ( { model | showAllDiary = not model.showAllDiary }, Cmd.none )

        SupportMsg supportMsg ->
            let
                ( support, request ) =
                    Support.update supportMsg model.support

                next =
                    { model | support = support }
            in
            case ( currentProject next, request ) of
                ( Just project, Just ask ) ->
                    supportRequest project.id ask next

                _ ->
                    ( next, Cmd.none )

        NextInspiration ->
            ( { model | inspiration = model.inspiration + 1, inspirationShown = 0 }, Cmd.none )

        NextQuestion ->
            ( { model | question = model.question + 1 }, Cmd.none )

        NextCrossover ->
            ( { model | crossover = model.crossover + 1 }, Cmd.none )

        AnotherExcerpt ->
            askMaterial model

        GoTo page ->
            goTo page model

        Forward ->
            forward model

        PlanMsg planMsg ->
            updatePlan planMsg model

        Send pending command ->
            send pending command model

        NoOp ->
            ( model, Cmd.none )


insertWord : String -> Model -> ( Model, Cmd Msg )
insertWord word model =
    let
        start =
            clamp 0 (String.length model.ideas) model.selectionStart

        end =
            clamp start (String.length model.ideas) model.selectionEnd

        before =
            String.left start model.ideas

        after =
            String.dropLeft end model.ideas

        prefix =
            if String.isEmpty before || String.endsWith " " before || String.endsWith "\n" before then
                ""

            else
                " "

        suffix =
            if String.isEmpty after || String.startsWith " " after || String.startsWith "\n" after then
                ""

            else
                " "

        insertion =
            prefix ++ word ++ suffix

        cursor =
            start + String.length insertion
    in
    send IgnoreReply
        (Command.FocusBrainstormIdeas cursor cursor)
        { model | ideas = before ++ insertion ++ after, timerStarted = True, stalledFor = 0, selectionStart = cursor, selectionEnd = cursor }


inspirationTick : Model -> Model
inspirationTick model =
    if model.inspirationShown + 1 >= inspirationSeconds then
        { model | inspiration = model.inspiration + 1, inspirationShown = 0 }

    else
        { model | inspirationShown = model.inspirationShown + 1 }


{-| The image shown: the session's own (its Project's cover and support images) first, then the
inspiration folder's.
-}
currentInspiration : Model -> Maybe String
currentInspiration model =
    case (model.material |> Maybe.map .images |> Maybe.withDefault []) ++ model.inspirations of
        [] ->
            Nothing

        images ->
            itemAt (modBy (List.length images) model.inspiration) images


{-| Seconds without writing, once something was written, before the stimuli change by themselves:
a pause is when a new angle helps most.
-}
stallSeconds : Int
stallSeconds =
    30


{-| Counts a pause and, once it is long enough, brings a new question, Project, image and words.
-}
stallTick : Model -> ( Model, Cmd Msg )
stallTick model =
    if not model.timerStarted then
        ( model, Cmd.none )

    else if model.stalledFor + 1 >= stallSeconds then
        send ApplyWords
            Command.ShuffleBrainstormWords
            { model
                | stalledFor = 0
                , question = model.question + 1
                , crossover = model.crossover + 1
                , inspiration = model.inspiration + 1
                , inspirationShown = 0
            }

    else
        ( { model | stalledFor = model.stalledFor + 1 }, Cmd.none )


{-| Asks the host for the session's material from the vault: its Project's, if it has one.
-}
askMaterial : Model -> ( Model, Cmd Msg )
askMaterial model =
    send (ApplyMaterial model.session)
        (Command.BrainstormMaterial (currentProject model |> Maybe.map .id |> Maybe.withDefault ""))
        model


materialDecoder : Decoder Material
materialDecoder =
    Decode.map2 Material
        (Decode.field "images" (Decode.list Decode.string))
        (Decode.field "excerpt"
            (Decode.nullable
                (Decode.map3 Excerpt
                    (Decode.field "title" Decode.string)
                    (Decode.field "text" Decode.string)
                    (Decode.field "fromProject" Decode.bool)
                )
            )
        )


{-| Questions that change the angle: reversal, no limits, other eyes, SCAMPER, the smallest version.
-}
questions : List String
questions =
    [ "How could this go completely wrong? Now turn each answer around."
    , "What if money and time were no object?"
    , "What would a child do here?"
    , "What would an expert in a completely different field do?"
    , "What would the 10-minute version look like?"
    , "What if it had to be done by tomorrow?"
    , "What could you leave out entirely?"
    , "What could you combine it with?"
    , "What could you make bigger, or much smaller?"
    , "What could you borrow from somewhere else?"
    , "What would you do if you were sure it couldn't fail?"
    , "What is the most boring possible answer? And the wildest?"
    , "Who else cares about this, and what would they suggest?"
    , "What would make this fun?"
    , "What would it look like in ten years?"
    , "What if you had to do it with no screen at all?"
    , "What is everyone else doing, and what is the opposite?"
    , "What question are you avoiding?"
    , "What would you do with a tenth of the effort?"
    , "What would you do with ten times the effort?"
    , "How would your favourite author, artist or hero approach it?"
    , "What could you replace, or swap the order of?"
    , "What would it be as a game?"
    , "What would make it easier for the next person?"
    , "What small experiment would tell you the most?"
    , "What if you had to explain it to a stranger in one sentence?"
    , "What could you reuse that already exists?"
    , "What would you need to believe for the craziest idea to work?"
    , "Which constraint could you remove? Which could you add?"
    , "What would you try first if nobody were watching?"
    ]


{-| Active Projects other than the session's own, for a forced connection.
-}
crossoverProjects : Model -> List Project
crossoverProjects model =
    let
        own =
            currentProject model |> Maybe.map .id
    in
    List.filter (\item -> item.status == ProjectStatus.Active && Just item.id /= own) model.snapshot.projects


{-| The ideas written so far: one per non-empty line.
-}
ideaCount : String -> Int
ideaCount ideas =
    String.lines ideas |> List.filter (\line -> not (String.isEmpty (String.trim line))) |> List.length


{-| A soft aim: 20 to start, then the next ten above what is written.
-}
ideaAim : Int -> Int
ideaAim count =
    if count < 20 then
        20

    else
        (count // 10 + 1) * 10


partnerTick : Model -> ( Model, Cmd Msg )
partnerTick model =
    let
        partner =
            model.partner

        counted =
            { partner | sinceReply = partner.sinceReply + 1, quietFor = partner.quietFor + 1 }

        wroteSince =
            model.ideas /= partner.askedWith

        due =
            (wroteSince && counted.sinceReply >= partnerSoonest && counted.quietFor >= partnerPause)
                || counted.sinceReply >= partnerEvery
    in
    if not partner.on || partner.asking then
        ( model, Cmd.none )

    else if due && model.seconds > 0 then
        askPartner { model | partner = counted }

    else
        ( { model | partner = counted }, Cmd.none )


askPartner : Model -> ( Model, Cmd Msg )
askPartner model =
    let
        partner =
            model.partner
    in
    if partner.asking || model.session == Nothing then
        ( model, Cmd.none )

    else
        send (PartnerReply partner.generation)
            (Command.SuggestIdeas
                { topic = sessionTopic model
                , desiredOutcome = model.desiredOutcome
                , ideas = model.ideas
                , offered = partner.offered
                }
            )
            { model | partner = { partner | asking = True, askedWith = model.ideas } }


withoutSuggestion : String -> Partner -> Partner
withoutSuggestion suggestion partner =
    { partner
        | ideas = List.filter ((/=) suggestion) partner.ideas
        , considerations = List.filter ((/=) suggestion) partner.considerations
    }


{-| How long one inspiration image stays before the next.
-}
inspirationSeconds : Int
inspirationSeconds =
    180


{-| What the session is about, as the partner is told.
-}
sessionTopic : Model -> String
sessionTopic model =
    case model.session of
        Just (TopicSession fields) ->
            fields.topic

        Just (TaskSession _) ->
            currentAction model |> Maybe.map .title |> Maybe.withDefault ""

        Just (ProjectSession _) ->
            currentProject model |> Maybe.map .title |> Maybe.withDefault ""

        Nothing ->
            ""


{-| Whether there is anything to save: ideas, or for a Project plan its Purpose or Desired outcome too.
-}
canSave : Model -> Bool
canSave model =
    case model.session of
        Just (ProjectSession _) ->
            List.any (not << String.isEmpty << String.trim) [ model.ideas, model.purpose, model.desiredOutcome ]

        _ ->
            not (String.isEmpty (String.trim model.ideas))


save : Model -> ( Model, Cmd Msg )
save model =
    if not (canSave model) then
        ( model, Cmd.none )

    else
        case model.session of
            Just (ProjectSession projectId) ->
                send FinishSave
                    (Command.SaveProjectBrainstorm
                        { projectId = projectId
                        , purpose = String.trim model.purpose
                        , desiredOutcome = String.trim model.desiredOutcome
                        , ideas = model.ideas
                        }
                    )
                    { model | saving = True }

            Just (TopicSession fields) ->
                send FinishSave (Command.SaveStandaloneBrainstorm fields.topic model.ideas) { model | saving = True }

            Just (TaskSession _) ->
                case currentAction model of
                    Just action ->
                        send FinishSave
                            (Command.SaveBrainstorm action.id
                                model.ideas
                                (Maybe.map (always model.desiredOutcome) (currentProject model))
                                (Maybe.map (always model.purpose) (currentProject model))
                            )
                            { model | saving = True }

                    Nothing ->
                        ( model, Cmd.none )

            Nothing ->
                ( model, Cmd.none )


-- PLANNING


{-| What the plan is made in (`Gtd.Plan`).
-}
planWorld : Model -> Plan.World
planWorld model =
    let
        planned =
            case model.plan of
                Just plan ->
                    Plan.target plan

                Nothing ->
                    currentProject model |> Maybe.map .id
    in
    { projects = model.snapshot.projects
    , actions = model.snapshot.actions
    , mac = model.mac
    , touch = model.touch
    , actionId = currentAction model |> Maybe.map .id
    , detail =
        case model.projectDetail of
            Just detail ->
                if Just detail.projectId == planned then
                    Just { ideas = detail.ideas, steps = detail.steps }

                else
                    Nothing

            Nothing ->
                Nothing
    }


{-| Whether there is an idea to plan with: one written now, or one waiting from an earlier plan.
-}
canPlan : Model -> Bool
canPlan model =
    ideaCount model.ideas + Plan.waitingIdeas (planWorld model) > 0


goTo : Page -> Model -> ( Model, Cmd Msg )
goTo page model =
    let
        plan =
            case model.plan of
                Just started ->
                    started

                Nothing ->
                    Plan.start { target = currentProject model |> Maybe.map .id, title = plannedTitle (sessionTopic model) }

        open enter =
            let
                ( next, cmd ) =
                    enter (planWorld model) model.ideas plan
            in
            ( { model | page = page, plan = Just next }
            , Cmd.batch [ Browser.Dom.setViewportOf planMainId 0 0 |> Task.attempt (\_ -> Focused), Cmd.map PlanMsg cmd ]
            )
    in
    if model.saving then
        ( model, Cmd.none )

    else
        case page of
            Ideas ->
                ( { model | page = Ideas }, Browser.Dom.focus "dg-brainstorm-ideas" |> Task.attempt (\_ -> Focused) )

            Organise ->
                if canPlan model then
                    open Plan.enterOrganise

                else
                    ( model, Cmd.none )

            NextActions ->
                if canPlan model then
                    open Plan.enterActions

                else
                    ( model, Cmd.none )


planMainId : String
planMainId =
    "dg-plan-main"


{-| A Project's name from the topic: “Brainstorm Mum's birthday” plans “Mum's birthday”.
-}
plannedTitle : String -> String
plannedTitle topic =
    let
        trimmed =
            String.trim topic

        rest =
            String.dropLeft (String.length "brainstorm") trimmed

        without word name =
            if String.startsWith word (String.toLower name) then
                String.trim (String.dropLeft (String.length word) name)

            else
                name

        name_ =
            List.foldl without (String.trim rest) [ ":", "- ", "– ", "ideas for ", "about ", "for " ]
    in
    if String.startsWith "brainstorm" (String.toLower trimmed) && List.member (String.left 1 rest) [ " ", ":" ] && name_ /= "" then
        name_

    else
        trimmed


{-| ⌘↵: on from where the session is. The ideas alone are saved as before, except in a plan, which goes
on to organise them.
-}
forward : Model -> ( Model, Cmd Msg )
forward model =
    case model.page of
        Ideas ->
            case model.session of
                Just (ProjectSession _) ->
                    if canPlan model then
                        goTo Organise model

                    else
                        save model

                _ ->
                    save model

        Organise ->
            goTo NextActions model

        NextActions ->
            savePlan model


savePlan : Model -> ( Model, Cmd Msg )
savePlan model =
    case model.plan of
        Just plan ->
            if model.saving then
                ( model, Cmd.none )

            else
                case Plan.submit (planWorld model) { purpose = model.purpose, desiredOutcome = model.desiredOutcome, ideas = model.ideas } plan of
                    Ok command ->
                        send FinishSave (Command.SavePlan command) { model | saving = True, error = Nothing }

                    Err ( next, cmd ) ->
                        ( { model | plan = Just next }, Cmd.map PlanMsg cmd )

        Nothing ->
            ( model, Cmd.none )


updatePlan : Plan.Msg -> Model -> ( Model, Cmd Msg )
updatePlan planMsg model =
    case model.plan of
        Nothing ->
            ( model, Cmd.none )

        Just plan ->
            let
                ( next, cmd ) =
                    Plan.update (planWorld model) planMsg plan

                changed =
                    { model | plan = Just next }

                ( loaded, loadCmd ) =
                    if Plan.target next == Plan.target plan then
                        ( changed, Cmd.none )

                    else
                        followTarget changed
            in
            ( loaded, Cmd.batch [ Cmd.map PlanMsg cmd, loadCmd ] )


{-| Another Project was chosen to add to, or none: what the one before said goes with it.
-}
followTarget : Model -> ( Model, Cmd Msg )
followTarget model =
    let
        without said typed =
            if model.projectDetail |> Maybe.map (\detail -> said detail == typed) |> Maybe.withDefault False then
                ""

            else
                typed

        next =
            { model
                | projectDetail = Nothing
                , purpose = without .purpose model.purpose
                , desiredOutcome = without .desiredOutcome model.desiredOutcome
            }
    in
    case model.plan |> Maybe.andThen Plan.target of
        Just projectId ->
            send IgnoreReply (Command.LoadProjectDetail projectId) next

        Nothing ->
            ( next, Cmd.none )


{-| Ideas waiting in the Project join the plan as soon as they are read, without moving the focus.
-}
followDetail : Model -> Model
followDetail model =
    case ( model.plan, model.page ) of
        ( Just plan, Organise ) ->
            { model | plan = Just (Plan.follow (planWorld model) plan) }

        _ ->
            model


orElse : String -> String -> String
orElse fallback current =
    if String.isEmpty current then
        fallback

    else
        current


{-| The work Shuffle or Change topic is about to clear, when there is any.
Purpose and Desired outcome come filled in from the Project, so they only count once something was typed.
-}
setAside : Model -> Maybe SetAside
setAside model =
    if model.plan == Nothing && String.isEmpty (String.trim model.ideas) && (not model.timerStarted || String.isEmpty (String.trim (model.desiredOutcome ++ model.purpose))) then
        model.setAside

    else
        Just
            { session = model.session
            , topicDraft = model.topicDraft
            , purpose = model.purpose
            , desiredOutcome = model.desiredOutcome
            , ideas = model.ideas
            , seconds = model.seconds
            , page = model.page
            , plan = model.plan
            }


{-| A set-aside session back as it was, with its own material from the vault asked again.
-}
restoreSession : Model -> ( Model, Cmd Msg )
restoreSession model =
    let
        ( asked, materialCmd ) =
            askMaterial { model | material = Nothing, stalledFor = 0 }

        ( loaded, detailCmd ) =
            loadProjectDetail asked
    in
    ( loaded, Cmd.batch [ materialCmd, detailCmd ] )


newSession : Model -> ( Model, Cmd Msg )
newSession model =
    let
        reset =
            { model
                | purpose = ""
                , desiredOutcome = ""
                , ideas = ""
                , seconds = sessionSeconds
                , timerStarted = False
                , selectionStart = 0
                , selectionEnd = 0
                , error = Nothing
                , partner = idlePartner (model.partner.generation + 1)
                , projectDetail = Nothing
                , support = Support.init
                , showAllDiary = False
                , stalledFor = 0
                , material = Nothing
                , page = Ideas
                , plan = Nothing
            }

        ( shuffled, shuffleCmd ) =
            send ApplyWords Command.ShuffleBrainstormWords reset

        ( withMaterial, materialCmd ) =
            askMaterial shuffled

        ( loaded, detailCmd ) =
            loadProjectDetail withMaterial
    in
    ( loaded, Cmd.batch [ shuffleCmd, materialCmd, detailCmd, focusFromTop "dg-brainstorm-ideas" ] )


{-| Once a new session knows what its Project says already, the cursor goes to the first thing missing:
Purpose, then Desired outcome, then the ideas. Never once something was written.
-}
focusFirstMissing : Model -> Model -> Cmd Msg
focusFirstMissing before model =
    let
        blank =
            String.trim >> String.isEmpty
    in
    if before.projectDetail /= Nothing || before.timerStarted || not (blank before.ideas) || model.page /= Ideas then
        Cmd.none

    else if blank model.purpose then
        focusFromTop "dg-brainstorm-purpose"

    else if blank model.desiredOutcome then
        focusFromTop "dg-brainstorm-outcome"

    else
        Cmd.none


{-| Puts the cursor into a field, then shows the session from the top: focusing alone may scroll past the topic.
-}
focusFromTop : String -> Cmd Msg
focusFromTop fieldId =
    Browser.Dom.focus fieldId
        |> Task.onError (\_ -> Task.succeed ())
        |> Task.andThen (\_ -> Browser.Dom.setViewportOf "dg-brainstorm-content" 0 0)
        |> Task.attempt (\_ -> Focused)


loadProjectDetail : Model -> ( Model, Cmd Msg )
loadProjectDetail model =
    case currentProject model of
        Just project ->
            send IgnoreReply (Command.LoadProjectDetail project.id) model

        Nothing ->
            ( model, Cmd.none )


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
            send (ReadSupport projectId path) (Command.ReadSupportNote projectId path) model

        Support.SaveNote path body ->
            send IgnoreReply (Command.UpdateSupportNote projectId path body) model

        Support.CreateNoteNamed title ->
            send (OpenNewSupportNote projectId) (Command.CreateSupportNote projectId title) model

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
    ( { model | requests = requests, saving = hasSavingRequest requests }
    , brainstormToHost (Host.envelope requestId (Command.encode command))
    )


hasSavingRequest : Requests Pending -> Bool
hasSavingRequest requests =
    Host.pending requests
        |> List.any
            (\pending ->
                case pending of
                    FinishSave ->
                        True

                    ApplyWords ->
                        False

                    IgnoreReply ->
                        False

                    ReadSupport _ _ ->
                        False

                    OpenNewSupportNote _ ->
                        False

                    PartnerReply _ ->
                        False

                    ApplyMaterial _ ->
                        False
            )



-- HOST EVENTS


type HostEvent
    = SnapshotEvent Snapshot
    | PlanProjectEvent ProjectId
    | BrainstormActionEvent ActionId
    | ProjectDetailEvent ProjectDetail
    | InspirationsEvent (List String)
    | Replied Host.Outcome


receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    case Decode.decodeValue hostEventDecoder value of
        Err _ ->
            ( model, Cmd.none )

        Ok (SnapshotEvent snapshot) ->
            applySnapshot snapshot model

        Ok (PlanProjectEvent projectId) ->
            if model.session == Just (ProjectSession projectId) then
                ( model, Cmd.none )

            else
                -- Whatever was under way is set aside, as Change topic does, so it can be restored.
                newSession
                    { model
                        | session = Just (ProjectSession projectId)
                        , setAside = setAside model
                        , partner = idlePartner (model.partner.generation + 1)
                    }

        -- An Action opened elsewhere (board, Project page, "What to do next?"); the session already on it stays.
        Ok (BrainstormActionEvent actionId) ->
            if model.session == Just (TaskSession actionId) then
                ( model, Cmd.none )

            else
                update (StartAction actionId) model

        Ok (InspirationsEvent images) ->
            -- The same list comes with every refresh; only a changed one is taken, keeping the image shown.
            if images == model.inspirations then
                ( model, Cmd.none )

            else
                ( { model | inspirations = images }, Cmd.none )

        Ok (ProjectDetailEvent detail) ->
            if Just detail.projectId == (currentProject model |> Maybe.map .id) then
                -- Only fill an empty field, so a refresh never overwrites restored or typed text.
                let
                    filled =
                        { model
                            | projectDetail = Just detail
                            , support =
                                case model.projectDetail of
                                    Just before ->
                                        Support.follow before.material detail.material model.support

                                    Nothing ->
                                        model.support
                            , purpose = orElse detail.purpose model.purpose
                            , desiredOutcome = orElse detail.desiredOutcome model.desiredOutcome
                          }
                            |> followDetail
                in
                ( filled, focusFirstMissing model filled )

            else if Just detail.projectId == (model.plan |> Maybe.andThen Plan.target) then
                -- A Project chosen for a topic of one's own brings what it says already.
                ( { model
                    | projectDetail = Just detail
                    , purpose =
                        if model.projectDetail == Nothing then
                            orElse model.purpose detail.purpose

                        else
                            model.purpose
                    , desiredOutcome =
                        if model.projectDetail == Nothing then
                            orElse model.desiredOutcome detail.desiredOutcome

                        else
                            model.desiredOutcome
                  }
                    |> followDetail
                , Cmd.none
                )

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
                ( Err message, Just (PartnerReply generation) ) ->
                    if generation == next.partner.generation then
                        let
                            partner =
                                next.partner
                        in
                        -- Waits a while before trying again, and says why in its own panel.
                        ( { next | partner = { partner | asking = False, sinceReply = -60, problem = Just message } }, Cmd.none )

                    else
                        ( next, Cmd.none )

                ( Err message, _ ) ->
                    ( { next | error = Just message }, Cmd.none )

                ( Ok resultValue, _ ) ->
                    finish (Maybe.withDefault IgnoreReply pending)
                        resultValue
                        { next | error = Nothing }


applySnapshot : Snapshot -> Model -> ( Model, Cmd Msg )
applySnapshot snapshot model =
    let
        next =
            { model | snapshot = snapshot }
    in
    case model.session of
        Just (TopicSession _) ->
            ( next, Cmd.none )

        -- A plan stays on its Project while the vault changes around it.
        Just (ProjectSession _) ->
            ( next, Cmd.none )

        -- The list of topics redraws from the snapshot by itself.
        Nothing ->
            ( next, Cmd.none )

        -- An Action brainstormed (saved, so done) or gone otherwise: back to the list, not on to another.
        Just (TaskSession actionId) ->
            case Data.findAction actionId (candidates snapshot) of
                Just action ->
                    loadProjectDetail { next | session = Just (TaskSession action.id) }

                Nothing ->
                    if model.saving && model.plan /= Nothing then
                        -- The plan being saved completes its Action before the reply is here.
                        ( next, Cmd.none )

                    else
                        ( setAsideFinished next, Cmd.none )


{-| Ideas not saved yet (the Action was changed elsewhere) are set aside with Undo; after a save there are none.
-}
setAsideFinished : Model -> Model
setAsideFinished model =
    let
        cleared =
            clearSession model
    in
    { cleared | setAside = setAside model }


{-| Back to the list of topics, with nothing left of the session.
-}
clearSession : Model -> Model
clearSession model =
    { model
        | session = Nothing
        , topicDraft = ""
        , ideas = ""
        , purpose = ""
        , desiredOutcome = ""
        , projectDetail = Nothing
        , support = Support.init
        , showAllDiary = False
        , seconds = sessionSeconds
        , timerStarted = False
        , page = Ideas
        , plan = Nothing
    }


finish : Pending -> Decode.Value -> Model -> ( Model, Cmd Msg )
finish pending resultValue model =
    case pending of
        ApplyWords ->
            case Decode.decodeValue (Decode.list Decode.string) resultValue of
                Ok words ->
                    ( { model | words = words }, Cmd.none )

                Err _ ->
                    ( model, Cmd.none )

        FinishSave ->
            let
                closed =
                    { model | partner = idlePartner (model.partner.generation + 1) }
            in
            case ( model.session, model.page ) of
                -- An Action's session stays until the snapshot shows the Action done.
                ( Just (TaskSession _), Ideas ) ->
                    ( { closed | ideas = "", plan = Nothing }, Cmd.none )

                ( Nothing, _ ) ->
                    ( { closed | ideas = "" }, Cmd.none )

                -- Saved; the Project page takes over a plan.
                _ ->
                    ( clearSession closed, Cmd.none )

        ReadSupport projectId path ->
            case ( currentProject model, Decode.decodeValue Decode.string resultValue ) of
                ( Just project, Ok body ) ->
                    if project.id == projectId then
                        ( { model | support = Support.gotNoteBody path body model.support }, Cmd.none )

                    else
                        ( model, Cmd.none )

                _ ->
                    ( model, Cmd.none )

        OpenNewSupportNote projectId ->
            case ( currentProject model, Decode.decodeValue Decode.string resultValue ) of
                ( Just project, Ok path ) ->
                    if project.id == projectId then
                        let
                            ( support, request ) =
                                Support.noteCreated path model.support
                        in
                        supportRequest projectId request { model | support = support }

                    else
                        ( model, Cmd.none )

                _ ->
                    ( model, Cmd.none )

        ApplyMaterial session ->
            if session /= model.session then
                ( model, Cmd.none )

            else
                case Decode.decodeValue materialDecoder resultValue of
                    Ok material ->
                        ( { model | material = Just material }, Cmd.none )

                    Err _ ->
                        ( model, Cmd.none )

        PartnerReply generation ->
            if generation /= model.partner.generation then
                ( model, Cmd.none )

            else
                let
                    partner =
                        model.partner

                    decoded =
                        Decode.decodeValue
                            (Decode.map2 Tuple.pair
                                (Decode.field "ideas" (Decode.list Decode.string))
                                (Decode.field "considerations" (Decode.list Decode.string))
                            )
                            resultValue
                            |> Result.withDefault ( [], [] )

                    ( ideas, considerations ) =
                        decoded
                in
                ( { model
                    | partner =
                        { partner
                            | asking = False
                            , sinceReply = 0
                            , problem = Nothing
                            , ideas = ideas ++ partner.ideas
                            , considerations = considerations ++ partner.considerations
                            , offered = partner.offered ++ ideas ++ considerations
                        }
                  }
                , Cmd.none
                )

        IgnoreReply ->
            ( model, Cmd.none )



-- VIEW


view : Model -> Html Msg
view model =
    let
        available =
            candidates model.snapshot
    in
    div [ class "dg-view dg-brainstorm-view", Ui.onModEnter Forward ]
        [ header [ class "dg-view-header" ]
            [ div [ class "dg-view-title" ]
                [ h2 [] [ text "Brainstorm" ]
                , span [ class "dg-count" ]
                    [ text (String.fromInt (List.length available)) ]
                ]
            , if model.session == Nothing then
                text ""

              else
                pageSteps model
            , case ( model.session, model.page == Ideas, model.timerStarted ) of
                ( Just _, True, False ) ->
                    button [ onClick StartTimer ] [ text "Start five minutes" ]

                ( Just _, True, True ) ->
                    span [ classList [ ( "dg-brainstorm-timer", True ), ( "is-done", model.seconds == 0 ) ] ]
                        [ text
                            (if model.seconds == 0 then
                                "✓ five minutes reached"

                             else
                                Ui.timer model.seconds
                            )
                        ]

                _ ->
                    text ""
            ]
        , Ui.maybeView model.error (\message -> div [ class "dg-panel dg-error" ] [ text message ])
        , Ui.maybeView model.setAside
            (\_ ->
                div [ class "dg-panel dg-undo-bar", attribute "role" "status" ]
                    [ span [] [ text "Your ideas from the last session were set aside." ]
                    , button [ class "mod-cta", onClick RestoreSetAside ] [ text "Undo" ]
                    , button [ class "dg-flat-button", onClick DismissSetAside ] (Ui.iconLabel "×" "Dismiss")
                    ]
            )
        , case model.session of
            Just session ->
                case ( model.page, model.plan ) of
                    ( Organise, Just plan ) ->
                        Plan.viewOrganise (planConfig model) (planWorld model) plan

                    ( NextActions, Just plan ) ->
                        Plan.viewActions (planConfig model) (planWorld model) plan

                    _ ->
                        viewSession model session

            Nothing ->
                viewStart model
        ]


{-| The three steps of a session, each a click away.
-}
pageSteps : Model -> Html Msg
pageSteps model =
    let
        open =
            canPlan model

        stepButton page name usable =
            button
                ([ classList [ ( "dg-flat-button", True ), ( "is-current", model.page == page ) ]
                 , disabled (not usable)
                 , onClick (GoTo page)
                 ]
                    ++ (if model.page == page then
                            [ attribute "aria-current" "step" ]

                        else
                            []
                       )
                )
                [ text name ]
    in
    Html.nav [ class "dg-brainstorm-steps" ]
        [ stepButton Ideas "Ideas" True
        , stepButton Organise "Organise" open
        , stepButton NextActions "Next Actions" open
        ]


planConfig : Model -> Plan.Config Msg
planConfig model =
    { toMsg = PlanMsg
    , purpose = model.purpose
    , desiredOutcome = model.desiredOutcome
    , purposeChanged = PurposeChanged
    , outcomeChanged = OutcomeChanged
    , back =
        GoTo
            (if model.page == NextActions then
                Organise

             else
                Ideas
            )
    , forward = Forward
    , saving = model.saving
    }


{-| The start: the Actions that ask to be brainstormed, each one tap from its session, "Surprise me"
for a day without a preference, and a topic of one's own below.
-}
viewStart : Model -> Html Msg
viewStart model =
    let
        available =
            candidates model.snapshot
    in
    div [ class "dg-brainstorm-start-screen" ]
        [ if List.isEmpty available then
            div [ class "dg-workflow-complete dg-brainstorm-empty" ]
                [ span [] [ text "💡" ]
                , h3 [] [ text "Start a standalone brainstorm" ]
                , p [] [ text "No “brainstorm” Action is waiting. The result will be captured as an Inbox Item." ]
                ]

          else
            section [ class "dg-brainstorm-field dg-brainstorm-topics", attribute "aria-labelledby" "dg-brainstorm-topics-heading" ]
                [ h3 [ id "dg-brainstorm-topics-heading" ] [ text "What do you want to think about?" ]
                , ul [ class "dg-brainstorm-topic-list" ]
                    (List.map (topicRow model) available
                        ++ [ li []
                                [ button [ class "dg-flat-button dg-brainstorm-topic dg-brainstorm-surprise", onClick Surprise ]
                                    [ span [ class "dg-brainstorm-topic-icon", attribute "aria-hidden" "true" ] [ text "🎲" ]
                                    , span [ class "dg-brainstorm-topic-title" ] [ text "Surprise me" ]
                                    ]
                                ]
                           ]
                    )
                ]
        , section [ class "dg-brainstorm-field dg-brainstorm-start-field" ]
            [ label [ for "dg-brainstorm-topic" ]
                [ text
                    (if List.isEmpty available then
                        "Brainstorming topic"

                     else
                        "Or a topic of your own"
                    )
                ]
            , div [ class "dg-brainstorm-start" ]
                [ input
                    [ id "dg-brainstorm-topic"
                    , autofocus (List.isEmpty available)
                    , value model.topicDraft
                    , placeholder "What do you want to brainstorm?"
                    , onInput TopicChanged
                    , Ui.onEnter { enter = StartTopic, ignore = NoOp }
                    ]
                    []
                , button [ class "mod-cta", disabled (String.isEmpty (String.trim model.topicDraft)), onClick StartTopic ] [ text "Start brainstorming" ]
                ]
            ]
        ]


{-| One Action to brainstorm: a tap starts its session. Its Project is named, since several titles
start with the same "Brainstorm".
-}
topicRow : Model -> Action -> Html Msg
topicRow model action =
    let
        projectTitle =
            action.projectId
                |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects)
                |> Maybe.map .title
    in
    li []
        [ button [ class "dg-flat-button dg-brainstorm-topic", onClick (StartAction action.id) ]
            [ span [ class "dg-brainstorm-topic-icon", attribute "aria-hidden" "true" ] [ text "💡" ]
            , span [ class "dg-brainstorm-topic-main" ]
                [ span [ class "dg-brainstorm-topic-title" ] [ text action.title ]
                , Ui.maybeView projectTitle
                    (\title ->
                        span [ class "dg-brainstorm-topic-project" ]
                            [ span [ attribute "aria-hidden" "true" ] [ text "📁 " ], Ui.srOnly "Project: ", text title ]
                    )
                ]
            ]
        ]


viewSession : Model -> Session -> Html Msg
viewSession model session =
    let
        project =
            currentProject model

        standalone =
            case session of
                TopicSession _ ->
                    True

                _ ->
                    False

        planning =
            case session of
                ProjectSession _ ->
                    True

                _ ->
                    False

        sessionTitle =
            case session of
                TopicSession fields ->
                    fields.topic

                TaskSession _ ->
                    currentAction model |> Maybe.map .title |> Maybe.withDefault ""

                ProjectSession _ ->
                    project |> Maybe.map .title |> Maybe.withDefault "A Project that no longer exists"
    in
    div [ id "dg-brainstorm-content", class "dg-brainstorm-content", onPlanKey ]
        [ section [ class "dg-brainstorm-task" ]
            [ div []
                [ span []
                    [ text
                        (if standalone then
                            "Standalone topic"

                         else if planning then
                            "Plan this Project: why, what done looks like, every idea"

                         else
                            "Brainstorm this"
                        )
                    ]
                , h3 [] [ text sessionTitle ]
                , case project of
                    Just item ->
                        button [ onClick (Send IgnoreReply (Command.ShowProject item.id)) ] [ text item.title ]

                    Nothing ->
                        small []
                            [ text
                                (if standalone then
                                    "No source Action"

                                 else
                                    "No Project yet"
                                )
                            ]
                ]
            , button [ onClick AbandonTopic ]
                [ text
                    (if planning then
                        "Leave plan"

                     else
                        "Change topic"
                    )
                ]
            ]
        , div [ class "dg-brainstorm-stage" ]
            [ div [ class "dg-brainstorm-beside" ] [ questionView model, crossoverView model, wordsView model ]
            , div [ class "dg-brainstorm-centre" ]
                [ Ui.maybeView project (\_ -> whyView model)
                , section [ class "dg-brainstorm-field dg-ideas-field" ]
                    [ div [ class "dg-ideas-heading" ]
                        [ label [ for "dg-brainstorm-ideas" ] [ text "Your ideas" ]
                        , ideaCounter model.ideas
                        ]
                    , textarea
                        [ id "dg-brainstorm-ideas"
                        , attribute "data-brainstorm-ideas" "true"
                        , value model.ideas
                        , placeholder "Let it flow—there are no wrong answers.\n\nTry another angle. Reverse it. Find the simplest version. Imagine unlimited resources."
                        , onInput IdeasChanged
                        , onSelection IdeasSelected
                        ]
                        []
                    ]
                , if model.partnerAvailable then
                    partnerView model

                  else
                    text ""
                ]
            , div [ class "dg-brainstorm-beside" ] [ Ui.maybeView (currentInspiration model) inspirationView, excerptView model ]
            ]
        , Ui.maybeView project (projectContextView model)
        , ideasFooter model { planning = planning, standalone = standalone } project
        ]


{-| Why the Project matters and what is true at its end, before the ideas. Each says its question and an
example, because the two are easily taken for the same thing.
-}
whyView : Model -> Html Msg
whyView model =
    let
        field key name question current example changed =
            section [ class "dg-brainstorm-field" ]
                [ label [ for key ] [ text name, span [ class "dg-brainstorm-field-question" ] [ text question ] ]
                , textarea [ id key, value current, placeholder example, onInput changed ] []
                ]
    in
    div [ class "dg-brainstorm-why" ]
        [ field "dg-brainstorm-purpose" "Purpose" "Why does it matter?" model.purpose "For example: get to know the neighbours" PurposeChanged
        , field "dg-brainstorm-outcome" "Desired outcome" "What is true once it is done?" model.desiredOutcome "For example: everyone on the street has been to our garden party" OutcomeChanged
        ]


{-| What to do with the ideas: save them as they are, or plan a Project with them. A Project being planned
goes on to organise them; saving for later is beside it.
-}
ideasFooter : Model -> { planning : Bool, standalone : Bool } -> Maybe Project -> Html Msg
ideasFooter model { planning, standalone } project =
    let
        waiting =
            Plan.waitingIdeas (planWorld model)

        shortcut onMac elsewhere =
            Html.kbd [ class "dg-shortcut", attribute "aria-hidden" "true" ]
                [ text
                    (if model.mac then
                        "⌘" ++ onMac

                     else
                        "Ctrl+" ++ elsewhere
                    )
                ]

        saveButton name keys =
            button [ disabled (not (canSave model) || model.saving), onClick Save ]
                (text
                    (if model.saving then
                        "Saving…"

                     else
                        name
                    )
                    :: keys
                )

        planButton name keys =
            button [ class "mod-cta", disabled (not (canPlan model) || model.saving), onClick (GoTo Organise) ] [ text name, keys ]
    in
    div [ class "dg-workflow-footer" ]
        [ span []
            [ text
                (case project of
                    Just item ->
                        if planning then
                            "Give each idea its place now, or save them and organise later on the page of " ++ item.title ++ "."

                        else
                            "Save them into " ++ item.title ++ "'s support folder, or plan the Project with them."

                    Nothing ->
                        "Save them as one new Inbox Item, or turn them into a planned Project."
                )
            , if waiting == 0 then
                text ""

              else
                text
                    (if waiting == 1 then
                        " 1 idea from an earlier plan comes along."

                     else
                        " " ++ String.fromInt waiting ++ " ideas from earlier plans come along."
                    )
            ]
        , div [ class "dg-brainstorm-ways" ]
            (if planning then
                [ saveButton "Save for later" [], planButton "Organise the ideas" (shortcut "↵" "Enter") ]

             else
                [ saveButton
                    (if standalone then
                        "Save ideas to Inbox"

                     else
                        "Save ideas and complete Action"
                    )
                    [ shortcut "↵" "Enter" ]
                , planButton
                    (if project == Nothing then
                        "Plan a Project from these"

                     else
                        "Plan the Project with these"
                    )
                    (shortcut "⇧↵" "Shift+Enter")
                ]
            )
        ]


{-| ⌘⇧↵ goes on to plan with the ideas.
-}
onPlanKey : Html.Attribute Msg
onPlanKey =
    custom "keydown"
        (Decode.map4 (\key shift meta ctrl -> key == "Enter" && shift && (meta || ctrl))
            (Decode.field "key" Decode.string)
            (Decode.field "shiftKey" Decode.bool)
            (Decode.field "metaKey" Decode.bool)
            (Decode.field "ctrlKey" Decode.bool)
            |> Decode.andThen
                (\pressed ->
                    if pressed then
                        Decode.succeed { message = GoTo Organise, stopPropagation = True, preventDefault = True }

                    else
                        Decode.fail "Another key"
                )
        )


diaryPreview : Int
diaryPreview =
    3


projectContextView : Model -> Project -> Html Msg
projectContextView model project =
    section
        [ class "dg-brainstorm-context"

        -- ⌘↵ in a note edited here keeps the note, and doesn't go on to save the session.
        , custom (Ui.cls "mod-enter") (Decode.succeed { message = NoOp, stopPropagation = True, preventDefault = False })
        ]
        [ div [ class "dg-section-heading" ]
            [ h3 [] [ text "Project material and diary" ]
            , span [ class "dg-count" ] [ text project.title ]
            ]
        , case model.projectDetail of
            Just detail ->
                if detail.projectId == project.id then
                    div [ class "dg-brainstorm-context-body" ]
                        (diaryView model detail.diary
                            :: List.map (Html.map SupportMsg) (Support.view detail.material model.support)
                        )

                else
                    contextLoading

            Nothing ->
                contextLoading
        ]


contextLoading : Html Msg
contextLoading =
    section [ class "dg-detail-section" ] [ span [ class "dg-muted" ] [ text "Loading Project material…" ] ]


diaryView : Model -> List DiaryEntry -> Html Msg
diaryView model entries =
    section [ class "dg-detail-section dg-project-diary-panel" ]
        [ div [ class "dg-detail-section-heading" ]
            [ h3 [ class "dg-detail-eyebrow" ] [ text "Diary" ]
            , span [ class "dg-detail-count" ] [ text (String.fromInt (List.length entries)) ]
            ]
        , div [ class "dg-diary-list" ]
            (if List.isEmpty entries then
                [ span [ class "dg-muted" ] [ text "No entries yet." ] ]

             else
                List.map (\entry -> div [] [ span [] [ text (Date.display entry.timestamp) ], p [] [ text entry.body ] ])
                    (if model.showAllDiary then
                        entries

                     else
                        List.take diaryPreview entries
                    )
            )
        , if List.length entries > diaryPreview then
            button [ class "dg-disclosure dg-diary-more dg-flat-button", onClick ToggleAllDiary ]
                [ text
                    (if model.showAllDiary then
                        "Show latest " ++ String.fromInt diaryPreview

                     else
                        "Show all " ++ String.fromInt (List.length entries)
                    )
                ]

          else
            text ""
        ]


{-| What stands beside the ideas to bring new ones, each with "Another". A pause in writing changes the
question, the Project, the image and the words by itself.
-}
stimulus : String -> String -> List (Html Msg) -> Msg -> Html Msg
stimulus key heading body more =
    section [ class ("dg-brainstorm-stimulus is-" ++ key) ]
        (div [ class "dg-brainstorm-stimulus-head" ]
            [ h4 [] [ text heading ]
            , button [ class "dg-flat-button dg-brainstorm-another", onClick more ] [ text "Another" ]
            ]
            :: body
        )


{-| A question that changes the angle.
-}
questionView : Model -> Html Msg
questionView model =
    stimulus "question"
        "❓ A question"
        [ p [] [ text (itemAt (modBy (List.length questions) model.question) questions |> Maybe.withDefault "") ] ]
        NextQuestion


{-| Another Project to combine with.
-}
crossoverView : Model -> Html Msg
crossoverView model =
    let
        projects =
            crossoverProjects model
    in
    Ui.maybeView (itemAt (modBy (max 1 (List.length projects)) model.crossover) projects)
        (\other ->
            stimulus "crossover"
                "🔀 Combine it with"
                [ p [] [ text "What if this met ", strong [] [ text other.title ], text "?" ] ]
                NextCrossover
        )


wordsView : Model -> Html Msg
wordsView model =
    section [ class "dg-word-bank" ]
        [ div [ class "dg-section-heading" ] [ h3 [] [ text "Random words" ], button [ onClick ShufflePrompts ] [ text "Shuffle words" ] ]
        , div [] (List.map (\word -> button [ onClick (InsertWord word) ] [ text word ]) model.words)
        ]


excerptView : Model -> Html Msg
excerptView model =
    Ui.maybeView (model.material |> Maybe.andThen .excerpt)
        (\found ->
            stimulus "excerpt"
                (if found.fromProject then
                    "📄 From the Project's notes"

                 else
                    "📄 From your vault"
                )
                [ p [ class "dg-brainstorm-excerpt-title" ] [ text found.title ]
                , p [ class "dg-brainstorm-excerpt" ] [ text found.text ]
                ]
                AnotherExcerpt
        )


{-| How many ideas so far, against a soft aim that moves on once reached. Only this session's text
is counted; nothing is kept.
-}
ideaCounter : String -> Html Msg
ideaCounter ideas =
    let
        count =
            ideaCount ideas

        aim =
            ideaAim count
    in
    span [ classList [ ( "dg-idea-count", True ), ( "is-past-first-aim", count >= 20 ) ] ]
        [ text
            ((if count == 1 then
                "1 idea"

              else
                String.fromInt count ++ " ideas"
             )
                ++ " · aim for "
                ++ String.fromInt aim
            )
        ]


{-| One image from the inspiration folder, changed every three minutes. It is there
to look at, not to read, so screen readers skip it.
-}
inspirationView : String -> Html Msg
inspirationView url =
    section [ class "dg-brainstorm-inspiration" ]
        [ img [ src url, alt "", attribute "aria-hidden" "true" ] []
        , div [ class "dg-brainstorm-inspiration-bar" ]
            [ small [] [ text "Inspiration · a new one every three minutes, or when you pause" ]
            , button [ class "dg-flat-button", onClick NextInspiration ] [ text "Next image" ]
            ]
        ]


{-| The partner's panel: how to start it, what it is doing, and what it offers.
-}
partnerView : Model -> Html Msg
partnerView model =
    let
        partner =
            model.partner

        status =
            if partner.asking then
                "Thinking…"

            else if not partner.on then
                "Stopped."

            else if model.seconds == 0 then
                "The five minutes are up; More asks again."

            else
                "Listening: it adds more when you pause."

        suggestion item =
            li [ class "dg-partner-item" ]
                [ span [] [ text item ]
                , button [ class "dg-partner-add", onClick (AddSuggestion item) ] [ text "+ Add" ]
                , button [ class "dg-flat-button dg-partner-dismiss", onClick (DismissSuggestion item) ] (Ui.iconLabel "×" ("Dismiss " ++ item))
                ]

        list heading items =
            if List.isEmpty items then
                text ""

            else
                div [ class "dg-partner-list" ] [ h4 [] [ text heading ], ul [] (List.map suggestion items) ]
    in
    section [ class "dg-brainstorm-partner" ]
        [ div [ class "dg-section-heading" ]
            [ h3 [] [ text "Local partner" ]
            , if partner.on || partner.asking then
                div [ class "dg-partner-controls" ]
                    [ button [ disabled partner.asking, onClick AskPartner ] [ text "More" ]
                    , button [ onClick StopPartner ] [ text "Stop" ]
                    ]

              else
                button [ class "mod-cta", onClick StartPartner ] [ text "Start local partner" ]
            ]
        , if partner.on || partner.asking || not (List.isEmpty partner.offered) then
            p [ class "dg-partner-status", attribute "aria-live" "polite" ] [ text status ]

          else
            p [ class "dg-muted" ]
                [ text "The local model from the agent settings adds ideas and things to consider while you write: when you pause, and at least every 45 seconds. It sees only this brainstorm, and nothing leaves this Mac." ]
        , Ui.maybeView partner.problem (\problem -> p [ class "dg-partner-problem" ] [ text ("⚠ " ++ problem) ])
        , list "Ideas" partner.ideas
        , list "To consider" partner.considerations
        ]


onSelection : (Int -> Int -> msg) -> Html.Attribute msg
onSelection tagger =
    on "select"
        (Decode.map2 tagger
            (Decode.at [ "target", "selectionStart" ] Decode.int)
            (Decode.at [ "target", "selectionEnd" ] Decode.int)
        )



-- QUERIES


{-| The open Actions that ask to be brainstormed, leaving out those in a Someday/Maybe Project (or
below one): that work isn't taken on yet.
-}
candidates : Snapshot -> List Action
candidates snapshot =
    snapshot.actions
        |> List.filter
            (\action ->
                ActionStatus.isOpen action.status
                    && String.contains "brainstorm" (String.toLower action.title)
                    && not (inSomeday snapshot 0 action.projectId)
            )


{-| Whether a Project or one above it is Someday/Maybe; the depth guards against a parent loop.
-}
inSomeday : Snapshot -> Int -> Maybe ProjectId -> Bool
inSomeday snapshot depth projectId =
    case projectId |> Maybe.andThen (\id -> Data.findProject id snapshot.projects) of
        Just project ->
            project.status == ProjectStatus.Someday || (depth < 20 && inSomeday snapshot (depth + 1) project.parentProjectId)

        Nothing ->
            False


currentAction : Model -> Maybe Action
currentAction model =
    case model.session of
        Just (TaskSession actionId) ->
            Data.findAction actionId (candidates model.snapshot)

        _ ->
            Nothing


currentProject : Model -> Maybe Project
currentProject model =
    case model.session of
        Just (ProjectSession projectId) ->
            Data.findProject projectId model.snapshot.projects

        _ ->
            currentAction model
                |> Maybe.andThen .projectId
                |> Maybe.andThen (\projectId -> Data.findProject projectId model.snapshot.projects)


itemAt : Int -> List a -> Maybe a
itemAt index items =
    if index < 0 then
        Nothing

    else
        List.drop index items |> List.head


-- DECODING


flagsDecoder : Decoder Flags
flagsDecoder =
    Decode.map7 Flags
        (Decode.field "snapshot" Data.snapshotDecoder)
        (Decode.field "words" (Decode.list Decode.string))
        (Decode.field "randomIndex" Decode.int)
        (Decode.oneOf [ Decode.field "partner" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.field "inspirations" (Decode.list Decode.string), Decode.succeed [] ])
        (Decode.oneOf [ Decode.field "mac" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.field "touch" Decode.bool, Decode.succeed False ])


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
        (Decode.field "desiredOutcome" Decode.string)
        (Decode.field "diary" (Decode.list diaryDecoder))
        Support.materialDecoder
        (Decode.oneOf [ Decode.field "ideas" (Decode.list planIdeaDecoder), Decode.succeed [] ])
        (Decode.oneOf [ Decode.field "steps" (Decode.list planStepDecoder), Decode.succeed [] ])


planIdeaDecoder : Decoder Plan.Source
planIdeaDecoder =
    Decode.map2 Plan.Source (Decode.field "path" Decode.string) (Decode.field "text" Decode.string)


planStepDecoder : Decoder { projectId : ProjectId, path : String, text : String }
planStepDecoder =
    Decode.map3 (\projectId path text -> { projectId = projectId, path = path, text = text })
        (Decode.field "projectId" Decode.string)
        (Decode.field "path" Decode.string)
        (Decode.field "text" Decode.string)


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "snapshot" ->
                        Decode.map SnapshotEvent (Decode.field "snapshot" Data.snapshotDecoder)

                    "inspirations" ->
                        Decode.map InspirationsEvent (Decode.field "urls" (Decode.list Decode.string))

                    "plan-project" ->
                        Decode.map PlanProjectEvent (Decode.field "projectId" Decode.string)

                    "brainstorm-action" ->
                        Decode.map BrainstormActionEvent (Decode.field "actionId" Decode.string)

                    "brainstorm-project-detail" ->
                        Decode.map ProjectDetailEvent (Decode.field "detail" projectDetailDecoder)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )
