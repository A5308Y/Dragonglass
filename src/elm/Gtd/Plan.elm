module Gtd.Plan exposing
    ( Config
    , Model
    , Msg
    , Source
    , World
    , enterActions
    , enterOrganise
    , follow
    , start
    , submit
    , target
    , update
    , viewActions
    , viewOrganise
    , waitingIdeas
    )

{-| Planning a Project from a brainstorm's ideas: the Brainstorm view's Organise and Next Actions steps.

Organise gives each idea its place with one key: a step of a part (a part becomes a sub-project),
an Action directly in the Project, a support note, Someday/Maybe, or gone. Next Actions then picks
what can start now; the later steps stay in the plan, off the board. Nothing is written before the
whole plan is saved, and for an existing Project the plan only adds.

Purpose, Desired outcome and the ideas as typed belong to the session (`Brainstorm`), which passes
them in; everything decided here lives in `Model`.

-}

import Browser.Dom
import Dict exposing (Dict)
import Gtd.ActionStatus as ActionStatus
import Gtd.Command as Command
import Gtd.Data as Data exposing (Action, Project)
import Gtd.Hierarchy as Hierarchy
import Gtd.Id exposing (ActionId, ProjectId)
import Gtd.ProjectStatus as ProjectStatus
import Gtd.Suggest as Suggest
import Html exposing (Html, button, div, h3, header, input, label, li, option, p, section, select, span, strong, text, textarea, ul)
import Html.Attributes exposing (attribute, checked, class, classList, disabled, for, id, placeholder, rows, selected, tabindex, type_, value)
import Html.Events exposing (custom, onCheck, onClick, onInput)
import Html.Keyed as Keyed
import Json.Decode as Decode exposing (Decoder)
import Kit.Picker as Picker exposing (Picker)
import Kit.Ui as Ui
import Set
import Task


{-| An idea waiting in an earlier plan note of the Project (`projectDetail.ideas`).
-}
type alias Source =
    { path : String, text : String }


{-| What the plan is made in: the vault as it is now, and what the host read of the Project planned.
-}
type alias World =
    { projects : List Project
    , actions : List Action
    , mac : Bool

    -- A touch screen: focusing a field there brings up the keyboard, so only a tap does.
    , touch : Bool

    -- The Action the session is about; saving the plan completes it, so it is no work left to do.
    , actionId : Maybe ActionId

    -- Nothing until the host has read the target Project.
    , detail : Maybe { ideas : List Source, steps : List { projectId : ProjectId, path : String, text : String } }
    }


type alias Model =
    { target : Maybe ProjectId

    -- The session is about this Project, so another can't be chosen.
    , fixed : Bool
    , title : String
    , board : Board
    , undo : List Board
    , partDraft : Maybe String
    , reword : Maybe String
    , contexts : Dict Int (Picker String)

    -- Creating was asked for while something was missing, so what is missing is now marked.
    , pressed : Bool
    }


{-| What Undo brings back.
-}
type alias Board =
    { ideas : List Idea
    , parts : List Part
    , current : Int
    , ticks : Dict Int Bool

    -- The next id for an idea or a part.
    , fresh : Int
    }


type alias Idea =
    { id : Int
    , text : String
    , origin : Origin
    , place : Place
    }


type Origin
    = Written String
    | Earlier Source
      -- A first step asked for in Next Actions, for a part that had none.
    | Asked


type Place
    = Undecided
    | Step Int
    | IsPart Int
    | Note
    | Maybe_
    | Gone


{-| A part and its steps in order. Part 0 is the Project itself: the steps directly in it.
-}
type alias Part =
    { key : Int
    , projectId : Maybe ProjectId
    , title : String

    -- The part a new one starts after; 0 for now.
    , after : Int
    , steps : List Int
    }


type Msg
    = Decide Place
    | Select Int
    | Move Int
    | StartPart
    | PartDraft String
    | AddPart
    | StartReword
    | RewordDraft String
    | FinishReword
    | Cancel
    | Undo
    | MoveUp Int
    | TakeOut Int
    | RemovePart Int
    | RenamePart Int String
    | StartAfter Int String
    | TitleChanged String
    | ChooseProject ProjectId
    | NewProject
    | Tick Int Bool
    | Wording Int String
    | ContextMsg Int (Picker.PickerMsg String)
    | UseContext Int String
    | NoOp


start : { target : Maybe ProjectId, title : String } -> Model
start session =
    { target = session.target
    , fixed = session.target /= Nothing
    , title = session.title
    , board =
        { ideas = []
        , parts = [ { key = 0, projectId = session.target, title = "", after = 0, steps = [] } ]
        , current = 0
        , ticks = Dict.empty
        , fresh = 1
        }
    , undo = []
    , partDraft = Nothing
    , reword = Nothing
    , contexts = Dict.empty
    , pressed = False
    }


{-| The existing Project planned, if any.
-}
target : Model -> Maybe ProjectId
target model =
    model.target


{-| How many ideas from earlier plans wait to come along.
-}
waitingIdeas : World -> Int
waitingIdeas world =
    world.detail |> Maybe.map (.ideas >> List.length) |> Maybe.withDefault 0


{-| Opens Organise, taking in what changed since: the ideas as typed now, the Project's own
sub-projects, and its ideas from earlier plans. Decisions about ideas that are still there stay.
-}
enterOrganise : World -> String -> Model -> ( Model, Cmd Msg )
enterOrganise world written model =
    let
        next =
            sync world written model
    in
    ( next, focusCurrent next )


sync : World -> String -> Model -> Model
sync world written model =
    model.board
        |> withoutBlankSteps
        |> syncParts world model.target
        |> syncWritten written
        |> syncEarlier world
        |> takeIn { model | partDraft = Nothing, reword = Nothing, pressed = False }


{-| Takes in ideas from the Project's earlier plans that were read while Organise is open.
-}
follow : World -> Model -> Model
follow world model =
    takeIn model (syncEarlier world model.board)


{-| A board that changed from outside. Undo goes back to boards with the same ideas and parts only.
-}
takeIn : Model -> Board -> Model
takeIn model board =
    let
        contents from =
            ( List.map .id from.ideas |> List.sort, List.map .key from.parts |> List.sort )

        next =
            { model
                | board = board
                , undo =
                    if contents board == contents model.board then
                        model.undo

                    else
                        []
            }
    in
    if findIdea board.current board == Nothing then
        advance next

    else
        next


{-| The Project's sub-projects that are on, or in the Backlog, are parts already; those chosen
earlier but gone since give their ideas back.
-}
syncParts : World -> Maybe ProjectId -> Board -> Board
syncParts world projectId board =
    let
        children =
            projectId
                |> Maybe.andThen (\found -> Data.findProject found world.projects)
                |> Maybe.map (Hierarchy.openChildren world.projects)
                |> Maybe.withDefault []
                |> List.filter (\child -> child.status /= ProjectStatus.Someday)

        childIds =
            List.map .id children

        left part =
            part.key == 0 || (part.projectId |> Maybe.map (\found -> List.member found childIds) |> Maybe.withDefault True)

        ( kept, dropped ) =
            List.partition left board.parts

        known =
            List.filterMap .projectId kept

        added =
            List.filter (\child -> not (List.member child.id known)) children
                |> List.indexedMap (\index child -> { key = board.fresh + index, projectId = Just child.id, title = child.title, after = 0, steps = [] })

        ( existing, new ) =
            List.partition (\part -> part.projectId /= Nothing) (List.filter (\part -> part.key /= 0) kept)
    in
    { board
        | parts = List.filter (\part -> part.key == 0) kept ++ existing ++ added ++ new
        , fresh = board.fresh + List.length added
    }
        |> releaseParts (List.map .key dropped)


{-| Ideas typed again as they were keep their place; new ones come undecided, and ones taken out go.
-}
syncWritten : String -> Board -> Board
syncWritten written board =
    let
        lines =
            String.lines written |> List.map ideaText |> List.filter (not << String.isEmpty)

        ( mine, others ) =
            List.partition isWritten board.ideas

        match line state =
            case takeFirst (\idea -> idea.origin == Written line) state.left of
                Just ( idea, rest ) ->
                    { state | left = rest, done = idea :: state.done }

                Nothing ->
                    { state
                        | fresh = state.fresh + 1
                        , done = { id = state.fresh, text = line, origin = Written line, place = Undecided } :: state.done
                    }

        matched =
            List.foldl match { left = mine, done = [], fresh = board.fresh } lines
    in
    { board | ideas = List.reverse matched.done ++ others, fresh = matched.fresh }
        |> withoutSteps (List.map .id matched.left)


{-| Ideas still open in the Project's earlier plans follow the new ones; one organised elsewhere
meanwhile goes, unless it has its place here already.
-}
syncEarlier : World -> Board -> Board
syncEarlier world board =
    case world.detail of
        Nothing ->
            board

        Just detail ->
            let
                match source state =
                    case takeFirst (\idea -> idea.origin == Earlier source) state.left of
                        Just ( idea, rest ) ->
                            { state | left = rest, done = idea :: state.done }

                        Nothing ->
                            { state
                                | fresh = state.fresh + 1
                                , done = { id = state.fresh, text = source.text, origin = Earlier source, place = Undecided } :: state.done
                            }

                ( earlier, others ) =
                    List.partition isEarlier board.ideas

                matched =
                    List.foldl match { left = earlier, done = [], fresh = board.fresh } detail.ideas

                ( gone, placed ) =
                    List.partition (\idea -> idea.place == Undecided) matched.left

                ( written, asked ) =
                    List.partition isWritten others
            in
            { board | ideas = written ++ List.reverse matched.done ++ placed ++ asked, fresh = matched.fresh }
                |> withoutSteps (List.map .id gone)


isWritten : Idea -> Bool
isWritten idea =
    case idea.origin of
        Written _ ->
            True

        _ ->
            False


isEarlier : Idea -> Bool
isEarlier idea =
    case idea.origin of
        Earlier _ ->
            True

        _ ->
            False


{-| A line as an idea: without the list mark it may start with (`ideasFromText` on the host).
-}
ideaText : String -> String
ideaText line =
    let
        trimmed =
            String.trim line
    in
    List.foldl
        (\mark found ->
            if found == trimmed && String.startsWith mark trimmed then
                String.trim (String.dropLeft (String.length mark) trimmed)

            else
                found
        )
        trimmed
        [ "- [ ] ", "- [x] ", "- ", "* ", "+ ", "• " ]


takeFirst : (a -> Bool) -> List a -> Maybe ( a, List a )
takeFirst test items =
    case items of
        [] ->
            Nothing

        first :: rest ->
            if test first then
                Just ( first, rest )

            else
                takeFirst test rest |> Maybe.map (Tuple.mapSecond ((::) first))


{-| Opens Next Actions. A new part without any step gets an empty one to word, since it needs
something to start with.
-}
enterActions : World -> String -> Model -> ( Model, Cmd Msg )
enterActions world written before =
    let
        model =
            sync world written (finishDrafts before)

        board =
            model.board

        ask part state =
            if part.key /= 0 && part.projectId == Nothing && part.after == 0 && List.isEmpty part.steps then
                { state
                    | ideas = state.ideas ++ [ { id = state.fresh, text = "", origin = Asked, place = Step part.key } ]
                    , parts = List.map (onPart part.key (\found -> { found | steps = [ state.fresh ] })) state.parts
                    , fresh = state.fresh + 1
                }

            else
                state

        next =
            { model | board = List.foldl ask board board.parts, pressed = False }
    in
    ( next, focusNext world next )


{-| Wording or a part's name still being typed counts when going on.
-}
finishDrafts : Model -> Model
finishDrafts model =
    let
        named =
            if model.partDraft |> Maybe.map (String.trim >> String.isEmpty) |> Maybe.withDefault True then
                { model | partDraft = Nothing }

            else
                addPart model
    in
    finishReword named


withoutBlankSteps : Board -> Board
withoutBlankSteps board =
    let
        ( blank, kept ) =
            List.partition (\idea -> idea.origin == Asked && String.isEmpty (String.trim idea.text)) board.ideas
    in
    { board | ideas = kept } |> withoutSteps (List.map .id blank)


withoutSteps : List Int -> Board -> Board
withoutSteps ids board =
    { board | parts = List.map (\part -> { part | steps = List.filter (\ideaId -> not (List.member ideaId ids)) part.steps }) board.parts }


{-| Ideas in parts that are gone are undecided again, and what started after one starts now.
-}
releaseParts : List Int -> Board -> Board
releaseParts keys board =
    { board
        | ideas =
            List.map
                (\idea ->
                    case idea.place of
                        Step key ->
                            if List.member key keys then
                                { idea | place = Undecided }

                            else
                                idea

                        IsPart key ->
                            if List.member key keys then
                                { idea | place = Undecided }

                            else
                                idea

                        _ ->
                            idea
                )
                board.ideas
        , parts =
            List.map
                (\part ->
                    if List.member part.after keys then
                        { part | after = 0 }

                    else
                        part
                )
                board.parts
    }



-- UPDATE


update : World -> Msg -> Model -> ( Model, Cmd Msg )
update world msg model =
    case msg of
        Decide place ->
            thenFocus (model |> remember |> onBoard (put model.board.current place) |> advance)

        Select ideaId ->
            thenFocus (model |> closeDrafts |> onBoard (\board -> { board | current = ideaId }))

        Move by ->
            thenFocus (model |> closeDrafts |> onBoard (step by))

        StartPart ->
            ( { model | partDraft = Just "", reword = Nothing }, focus partNameId )

        PartDraft draft ->
            ( { model | partDraft = Just draft }, Cmd.none )

        AddPart ->
            thenFocus (addPart model)

        StartReword ->
            ( { model | reword = findIdea model.board.current model.board |> Maybe.map .text, partDraft = Nothing }, focus rewordId )

        RewordDraft draft ->
            ( { model | reword = Just draft }, Cmd.none )

        FinishReword ->
            thenFocus (finishReword model)

        Cancel ->
            thenFocus (closeDrafts model)

        Undo ->
            case model.undo of
                before :: rest ->
                    thenFocus (closeDrafts { model | board = before, undo = rest })

                [] ->
                    ( model, Cmd.none )

        MoveUp ideaId ->
            let
                next =
                    model |> remember |> onBoard (\board -> { board | parts = List.map (\part -> { part | steps = moveUp ideaId part.steps }) board.parts })
            in
            -- The first step has no ↑, so from there the keys go back to the ideas.
            ( next, focusOr (upId ideaId) (rowId next.board.current) )

        TakeOut ideaId ->
            thenFocus (model |> remember |> onBoard (put ideaId Undecided >> (\board -> { board | current = ideaId })))

        RemovePart key ->
            thenFocus
                (model
                    |> remember
                    |> onBoard (\board -> { board | parts = List.filter (\part -> part.key /= key) board.parts } |> releaseParts [ key ])
                    |> landOnUndecided
                )

        RenamePart key title ->
            ( onBoard (\board -> { board | parts = List.map (onPart key (\part -> { part | title = title })) board.parts }) model, Cmd.none )

        StartAfter key after ->
            ( model |> remember |> onBoard (\board -> { board | parts = List.map (onPart key (\part -> { part | after = String.toInt after |> Maybe.withDefault 0 })) board.parts })
            , Cmd.none
            )

        TitleChanged title ->
            ( { model | title = title }, Cmd.none )

        ChooseProject projectId ->
            ( retarget world (Just projectId) model, focus purposeId )

        NewProject ->
            ( retarget world Nothing model, focus titleId )

        Tick ideaId on ->
            ( onBoard (\board -> { board | ticks = Dict.insert ideaId on board.ticks }) model
            , if on then
                focus (wordingId ideaId)

              else
                Cmd.none
            )

        Wording ideaId wording ->
            -- Undo is for places; a wording typed later stays when one is undone.
            ( { model | board = setText ideaId wording model.board, undo = List.map (setText ideaId wording) model.undo }, Cmd.none )

        ContextMsg ideaId pickerMsg ->
            let
                before =
                    contextOf ideaId model

                after =
                    Picker.update pickerMsg (contextSuggestions world before) identity before

                next =
                    { model | contexts = Dict.insert ideaId after model.contexts }
            in
            ( next
            , case pickerMsg of
                Picker.Keyed Ui.Enter ->
                    if String.isEmpty (Picker.query after) then
                        Cmd.none

                    else
                        focusMissing world next

                _ ->
                    Cmd.none
            )

        UseContext ideaId context ->
            let
                next =
                    { model | contexts = Dict.insert ideaId (Picker.init context (Just context)) model.contexts }
            in
            ( next, focusNext world next )

        NoOp ->
            ( model, Cmd.none )


{-| Another Project, or a new one: the ideas from the Project before go with it, and so do its parts.
-}
retarget : World -> Maybe ProjectId -> Model -> Model
retarget world projectId model =
    let
        board =
            model.board

        ( earlier, ideas ) =
            List.partition isEarlier board.ideas

        ( existing, parts ) =
            List.partition (\part -> part.key /= 0 && part.projectId /= Nothing) board.parts
    in
    { model
        | target = projectId
        , undo = []
        , board =
            { board | ideas = ideas, parts = List.map (onPart 0 (\part -> { part | projectId = projectId })) parts }
                |> withoutSteps (List.map .id earlier)
                |> releaseParts (List.map .key existing)
                |> syncParts world projectId
    }
        |> landOnUndecided


remember : Model -> Model
remember model =
    { model | undo = model.board :: model.undo, partDraft = Nothing, reword = Nothing }


closeDrafts : Model -> Model
closeDrafts model =
    { model | partDraft = Nothing, reword = Nothing }


onBoard : (Board -> Board) -> Model -> Model
onBoard change model =
    { model | board = change model.board }


onPart : Int -> (Part -> Part) -> Part -> Part
onPart key change part =
    if part.key == key then
        change part

    else
        part


setText : Int -> String -> Board -> Board
setText ideaId wording board =
    { board
        | ideas =
            List.map
                (\idea ->
                    if idea.id == ideaId then
                        { idea | text = wording }

                    else
                        idea
                )
                board.ideas
    }


{-| Gives an idea its place, taking it from the one it had.
-}
put : Int -> Place -> Board -> Board
put ideaId place board =
    let
        cleared =
            withoutSteps [ ideaId ] board
    in
    { cleared
        | ideas =
            List.map
                (\idea ->
                    if idea.id == ideaId then
                        { idea | place = place }

                    else
                        idea
                )
                cleared.ideas
        , parts =
            case place of
                Step key ->
                    List.map (onPart key (\part -> { part | steps = part.steps ++ [ ideaId ] })) cleared.parts

                _ ->
                    cleared.parts
    }


{-| The part named, with the idea as its first step; unnamed, the idea itself is the part.
-}
addPart : Model -> Model
addPart model =
    case ( findIdea model.board.current model.board, model.partDraft ) of
        ( Just idea, Just draft ) ->
            let
                name =
                    String.trim draft

                key =
                    model.board.fresh

                add title board =
                    { board | parts = board.parts ++ [ { key = key, projectId = Nothing, title = title, after = 0, steps = [] } ], fresh = key + 1 }
            in
            model
                |> remember
                |> onBoard
                    (if String.isEmpty name then
                        add idea.text >> put idea.id (IsPart key)

                     else
                        add name >> put idea.id (Step key)
                    )
                |> advance

        _ ->
            closeDrafts model


finishReword : Model -> Model
finishReword model =
    case ( findIdea model.board.current model.board, Maybe.map String.trim model.reword ) of
        ( Just idea, Just wording ) ->
            if String.isEmpty wording || wording == idea.text then
                closeDrafts model

            else
                model |> remember |> onBoard (setText idea.id wording)

        _ ->
            closeDrafts model


{-| On to the next idea without a place, from the current one down and then from the top.
-}
advance : Model -> Model
advance model =
    let
        board =
            model.board

        ( before, from ) =
            splitAt board.current board.ideas

        open =
            List.filter (\idea -> idea.place == Undecided) (List.drop 1 from ++ before)
    in
    case open of
        idea :: _ ->
            { model | board = { board | current = idea.id } }

        [] ->
            if findIdea board.current board == Nothing then
                { model | board = { board | current = List.head board.ideas |> Maybe.map .id |> Maybe.withDefault 0 } }

            else
                model


{-| Stays on the current idea if it has no place yet, else goes to the next without one.
-}
landOnUndecided : Model -> Model
landOnUndecided model =
    case findIdea model.board.current model.board of
        Just idea ->
            if idea.place == Undecided then
                model

            else
                advance model

        Nothing ->
            advance model


splitAt : Int -> List Idea -> ( List Idea, List Idea )
splitAt ideaId ideas =
    case ideas of
        [] ->
            ( [], [] )

        idea :: rest ->
            if idea.id == ideaId then
                ( [], ideas )

            else
                splitAt ideaId rest |> Tuple.mapFirst ((::) idea)


step : Int -> Board -> Board
step by board =
    let
        ids =
            List.map .id board.ideas

        ( before, _ ) =
            splitAt board.current board.ideas

        index =
            clamp 0 (List.length ids - 1) (List.length before + by)
    in
    { board | current = List.drop index ids |> List.head |> Maybe.withDefault board.current }


moveUp : Int -> List Int -> List Int
moveUp ideaId steps =
    case steps of
        first :: second :: rest ->
            if second == ideaId then
                second :: first :: rest

            else
                first :: moveUp ideaId (second :: rest)

        _ ->
            steps



-- FOCUS


rowId : Int -> String
rowId ideaId =
    "dg-plan-idea-" ++ String.fromInt ideaId


rewordId : String
rewordId =
    "dg-plan-reword"


partNameId : String
partNameId =
    "dg-plan-part-name"


titleId : String
titleId =
    "dg-plan-title"


purposeId : String
purposeId =
    "dg-plan-purpose"


upId : Int -> String
upId ideaId =
    "dg-plan-up-" ++ String.fromInt ideaId


partTitleId : Int -> String
partTitleId key =
    "dg-plan-part-" ++ String.fromInt key


wordingId : Int -> String
wordingId ideaId =
    "dg-plan-word-" ++ String.fromInt ideaId


contextId : Int -> String
contextId ideaId =
    "dg-plan-context-" ++ String.fromInt ideaId


tickId : Int -> String
tickId ideaId =
    "dg-plan-tick-" ++ String.fromInt ideaId


saveId : String
saveId =
    "dg-plan-save"


focus : String -> Cmd Msg
focus domId =
    Browser.Dom.focus domId |> Task.attempt (\_ -> NoOp)


focusOr : String -> String -> Cmd Msg
focusOr first second =
    Browser.Dom.focus first |> Task.onError (\_ -> Browser.Dom.focus second) |> Task.attempt (\_ -> NoOp)


focusCurrent : Model -> Cmd Msg
focusCurrent model =
    focusOr (rowId model.board.current) titleId


thenFocus : Model -> ( Model, Cmd Msg )
thenFocus model =
    ( model, focusCurrent model )


{-| To the first thing still missing, or to the button that saves when nothing is.
-}
focusNext : World -> Model -> Cmd Msg
focusNext world model =
    if world.touch then
        Cmd.none

    else
        focusMissing world model


focusMissing : World -> Model -> Cmd Msg
focusMissing world model =
    case missing world model of
        problem :: _ ->
            focusOr problem.at saveId

        [] ->
            focus saveId



-- WHAT THE PLAN MAKES


findIdea : Int -> Board -> Maybe Idea
findIdea ideaId board =
    List.filter (\idea -> idea.id == ideaId) board.ideas |> List.head


ideasIn : List Int -> Board -> List Idea
ideasIn ids board =
    List.filterMap (\ideaId -> findIdea ideaId board) ids


realParts : Model -> List Part
realParts model =
    List.filter (\part -> part.key /= 0) model.board.parts


project : World -> Part -> Maybe Project
project world part =
    part.projectId |> Maybe.andThen (\projectId -> Data.findProject projectId world.projects)


partTitle : World -> Part -> String
partTitle world part =
    project world part |> Maybe.map .title |> Maybe.withDefault part.title


titleOf : World -> Model -> Int -> String
titleOf world model key =
    realParts model |> List.filter (\part -> part.key == key) |> List.head |> Maybe.map (partTitle world) |> Maybe.withDefault ""


{-| The open Actions already in a part: its own for the Project itself, and those of everything below
for a sub-project, which is under way as soon as one of them is.
-}
openActions : World -> Part -> List Action
openActions world part =
    case part.projectId of
        Nothing ->
            []

        Just projectId ->
            let
                ids =
                    if part.key == 0 then
                        Set.singleton projectId

                    else
                        Set.insert projectId (Hierarchy.descendantIds projectId world.projects)
            in
            List.filter
                (\action ->
                    ActionStatus.isOpen action.status
                        && (Just action.id /= world.actionId)
                        && (Maybe.map (\found -> Set.member found ids) action.projectId |> Maybe.withDefault False)
                )
                world.actions


{-| The later steps an existing part has in its plan already.
-}
plannedSteps : World -> Part -> List String
plannedSteps world part =
    case ( part.projectId, world.detail ) of
        ( Just projectId, Just detail ) ->
            List.filter (\planned -> planned.projectId == projectId) detail.steps |> List.map .text

        _ ->
            []


{-| Why nothing in a part can start now, if so.
-}
waitsFor : World -> Model -> Part -> Maybe String
waitsFor world model part =
    if part.key == 0 then
        Nothing

    else
        case project world part of
            Just existing ->
                if existing.status /= ProjectStatus.Active then
                    Just ("In the " ++ ProjectStatus.label existing.status)

                else
                    existing.blockedByProjectIds
                        |> List.filterMap (\blockerId -> Data.findProject blockerId world.projects)
                        |> List.filter (\blocker -> ProjectStatus.isOpen blocker.status)
                        |> List.head
                        |> Maybe.map (\blocker -> "Blocked by " ++ blocker.title)

            Nothing ->
                if part.after == 0 then
                    Nothing

                else
                    Just ("Starts after " ++ titleOf world model part.after)


{-| The steps ticked as Next Actions: by default every one directly in the Project, and the first of
each part with nothing under way.
-}
nextSteps : World -> Model -> Part -> List Int
nextSteps world model part =
    if waitsFor world model part /= Nothing then
        []

    else
        let
            underWay =
                part.key /= 0 && not (List.isEmpty (openActions world part))

            isNext index ideaId =
                Dict.get ideaId model.board.ticks |> Maybe.withDefault (part.key == 0 || (index == 0 && not underWay))
        in
        List.indexedMap Tuple.pair part.steps |> List.filter (\( index, ideaId ) -> isNext index ideaId) |> List.map Tuple.second


{-| A part this plan has something for: every new one, and an existing one that gains steps.
-}
isTouched : Part -> Bool
isTouched part =
    part.projectId == Nothing || not (List.isEmpty part.steps)


contextOf : Int -> Model -> Picker String
contextOf ideaId model =
    Dict.get ideaId model.contexts |> Maybe.withDefault (Picker.init "" Nothing)


{-| What is missing before the plan can be saved, in the order it is on screen, and where to fix it.
-}
missing : World -> Model -> List { at : String, problem : String }
missing world model =
    let
        title =
            if model.target == Nothing && String.isEmpty (String.trim model.title) then
                [ { at = titleId, problem = "The Project needs a name" } ]

            else if model.target /= Nothing && world.detail == Nothing then
                [ { at = saveId, problem = "Still reading the Project" } ]

            else
                []

        ofPart part =
            let
                next =
                    nextSteps world model part

                name =
                    partTitle world part
            in
            if String.isEmpty (String.trim name) && part.key /= 0 then
                [ { at = partTitleId part.key, problem = "A part needs a name" } ]

            else if part.key /= 0 && isTouched part && waitsFor world model part == Nothing && List.isEmpty next && List.isEmpty (openActions world part) then
                [ { at = List.head part.steps |> Maybe.map tickId |> Maybe.withDefault saveId, problem = "No Next Action in " ++ name } ]

            else
                List.concatMap (ofStep name) (ideasIn next model.board)

        ofStep name idea =
            if String.isEmpty (String.trim idea.text) then
                [ { at = wordingId idea.id
                  , problem =
                        if String.isEmpty name then
                            "A Next Action needs words"

                        else
                            "No Next Action in " ++ name
                  }
                ]

            else if String.isEmpty (Picker.query (contextOf idea.id model)) then
                [ { at = contextId idea.id, problem = "Needs a context: " ++ idea.text } ]

            else
                []
    in
    title ++ List.concatMap ofPart model.board.parts


{-| The plan as it is saved; or, while something is missing, the way to the first of it.
-}
submit : World -> { purpose : String, desiredOutcome : String, ideas : String } -> Model -> Result ( Model, Cmd Msg ) Command.ProjectPlan
submit world session model =
    if not (List.isEmpty (missing world model)) then
        Err ( { model | pressed = True }, focusMissing world model )

    else
        let
            board =
                model.board

            next part =
                nextSteps world model part

            steps part =
                { next =
                    ideasIn (next part) board
                        |> List.map (\idea -> { text = String.trim idea.text, context = Picker.query (contextOf idea.id model) })
                , later = laterSteps world model part |> List.map (.text >> String.trim)
                }

            root =
                List.filter (\part -> part.key == 0) board.parts |> List.head |> Maybe.map steps |> Maybe.withDefault { next = [], later = [] }

            waitedFor =
                realParts model |> List.map .after

            encodePart part =
                let
                    chosen =
                        steps part
                in
                { key = String.fromInt part.key
                , projectId = Maybe.withDefault "" part.projectId
                , title = String.trim (partTitle world part)
                , after =
                    if part.after == 0 then
                        ""

                    else
                        String.fromInt part.after
                , next = chosen.next
                , later = chosen.later
                }

            placed place =
                List.filter (\idea -> idea.place == place) board.ideas |> List.map (.text >> String.trim)
        in
        Ok
            { projectId = Maybe.withDefault "" model.target
            , title = String.trim model.title
            , purpose = String.trim session.purpose
            , desiredOutcome = String.trim session.desiredOutcome
            , actionId = Maybe.withDefault "" world.actionId
            , ideas = String.trim session.ideas
            , next = root.next
            , later = root.later
            , parts = realParts model |> List.filter (\part -> isTouched part || List.member part.key waitedFor) |> List.map encodePart
            , notes = placed Note
            , someday = placed Maybe_

            -- One from an earlier plan is still open there, so it only moves when it was reworded.
            , undecided = List.filter (\idea -> idea.place == Undecided && not (isUnchangedEarlier idea)) board.ideas |> List.map (.text >> String.trim)
            , taken =
                List.filterMap
                    (\idea ->
                        case idea.origin of
                            Earlier source ->
                                if isUnchangedEarlier idea && idea.place == Undecided then
                                    Nothing

                                else
                                    Just source

                            _ ->
                                Nothing
                    )
                    board.ideas
            }


isUnchangedEarlier : Idea -> Bool
isUnchangedEarlier idea =
    case idea.origin of
        Earlier source ->
            source.text == idea.text

        _ ->
            False


laterSteps : World -> Model -> Part -> List Idea
laterSteps world model part =
    let
        next =
            nextSteps world model part
    in
    ideasIn (List.filter (\ideaId -> not (List.member ideaId next)) part.steps) model.board
        |> List.filter (\idea -> not (String.isEmpty (String.trim idea.text)))


{-| What saving makes, in words: only what is new.
-}
summary : World -> Model -> String
summary world model =
    let
        new =
            List.filter (\part -> part.projectId == Nothing) (realParts model)

        backlog =
            List.length (List.filter (\part -> part.after /= 0) new)

        count place =
            List.length (List.filter (\idea -> idea.place == place) model.board.ideas)

        some number words =
            if number == 0 then
                []

            else
                [ words ]

        items =
            some (List.length new)
                (Ui.plural (List.length new) "sub-project"
                    ++ (if backlog == 0 then
                            ""

                        else
                            " (" ++ String.fromInt backlog ++ " in the Backlog)"
                       )
                )
                ++ countOf "Next Action" (List.concatMap (nextSteps world model) model.board.parts)
                ++ countOf "later step" (List.concatMap (laterSteps world model) model.board.parts)
                ++ some (count Note) (Ui.plural (count Note) "support note")
                ++ some (count Maybe_) (String.fromInt (count Maybe_) ++ " Someday/Maybe")

        countOf noun found =
            some (List.length found) (Ui.plural (List.length found) noun)

        waiting =
            count Undecided
    in
    (case ( model.target, items ) of
        ( Nothing, [] ) ->
            "Makes 1 Project."

        ( Nothing, _ ) ->
            "Makes 1 Project with " ++ sentence items ++ "."

        ( Just _, [] ) ->
            "Adds nothing new yet."

        ( Just _, _ ) ->
            "Adds " ++ sentence items ++ "."
    )
        ++ (if waiting == 0 then
                ""

            else if waiting == 1 then
                " 1 idea waits under “Ideas to organise”."

            else
                " " ++ String.fromInt waiting ++ " ideas wait under “Ideas to organise”."
           )
        ++ (case ( List.length new > backlog, model.target |> Maybe.andThen (\projectId -> Data.findProject projectId world.projects) ) of
                ( True, Just existing ) ->
                    if existing.status == ProjectStatus.Active then
                        ""

                    else
                        " “" ++ existing.title ++ "” becomes Active, because a part of it starts now."

                _ ->
                    ""
           )


sentence : List String -> String
sentence items =
    case List.reverse items of
        last :: second :: before ->
            String.join ", " (List.reverse (second :: before)) ++ " and " ++ last

        _ ->
            String.concat items



-- VIEW


type alias Config msg =
    { toMsg : Msg -> msg
    , purpose : String
    , desiredOutcome : String
    , purposeChanged : String -> msg
    , outcomeChanged : String -> msg
    , back : msg
    , forward : msg
    , saving : Bool
    }


viewOrganise : Config msg -> World -> Model -> Html msg
viewOrganise config world model =
    let
        board =
            model.board

        undecided =
            List.length (List.filter (\idea -> idea.place == Undecided) board.ideas)

        total =
            List.length board.ideas

        position =
            splitAt board.current board.ideas |> Tuple.first |> List.length

        view =
            Html.map config.toMsg
    in
    div [ class "dg-plan", onUndo (config.toMsg Undo) ]
        [ div [ id "dg-plan-main", class "dg-plan-main dg-plan-organise" ]
            [ section [ class "dg-plan-ideas-side", attribute "aria-labelledby" "dg-plan-ideas-heading" ]
                [ view
                    (div [ class "dg-plan-ideas-head" ]
                        [ h3 [ id "dg-plan-ideas-heading" ]
                            [ text
                                (if undecided == 0 then
                                    "All ideas decided"

                                 else
                                    "Ideas"
                                )
                            ]
                        , span [ class "dg-count", attribute "role" "status" ]
                            [ text
                                (if undecided == 0 then
                                    String.fromInt total

                                 else
                                    String.fromInt undecided ++ " of " ++ String.fromInt total ++ " left"
                                )
                            ]
                        , div [ class "dg-plan-ideas-nav" ]
                            [ button [ class "dg-plan-phone-only", disabled (position == 0), onClick (Move -1) ] (Ui.iconLabel "‹" "Idea before")
                            , button [ class "dg-plan-phone-only", disabled (position + 1 >= total), onClick (Move 1) ] (Ui.iconLabel "›" "Next idea")
                            , button [ class "dg-flat-button", disabled (List.isEmpty model.undo), onClick Undo ] [ text "Undo" ]
                            ]
                        ]
                    )
                , view (Keyed.node "ol" [ class "dg-plan-idea-rows" ] (List.map (\idea -> ( String.fromInt idea.id, viewIdea world model idea )) board.ideas))
                , legend world
                ]
            , section [ class "dg-plan-side", attribute "aria-labelledby" "dg-plan-heading" ]
                (h3 [ id "dg-plan-heading", class "dg-sr-only" ] [ text "The plan" ]
                    :: viewWhy config world model
                    :: List.map view
                        (viewDirect world model
                            :: List.indexedMap (viewPart world model) (realParts model)
                            ++ [ viewPlaced "Support notes" Note model, viewPlaced "Someday/Maybe" Maybe_ model, viewEmpty model ]
                        )
                )
            ]
        , div [ class "dg-plan-footer" ]
            [ p []
                (if undecided == 0 then
                    [ strong [] [ text "Every idea has a place." ] ]

                 else
                    [ strong [] [ text (String.fromInt undecided ++ " still to decide.") ]
                    , text " You can go on anyway: they wait under “Ideas to organise” on the Project page."
                    ]
                )
            , button [ onClick config.back ] [ text "Back to ideas" ]
            , button [ class "mod-cta", onClick config.forward ] [ text "Choose Next Actions", shortcut (modKey world "↵" "Enter") ]
            ]
        ]


viewIdea : World -> Model -> Idea -> Html Msg
viewIdea world model idea =
    let
        placed =
            placeName world model idea.place
    in
    if idea.id /= model.board.current then
        li [ classList [ ( "dg-plan-idea-row", True ), ( "is-decided", idea.place /= Undecided ) ] ]
            [ button [ class "dg-flat-button", tabindex -1, onClick (Select idea.id) ]
                [ span [ class "dg-plan-idea-words" ] [ text idea.text ]
                , span [ class "dg-plan-idea-place" ] [ text placed ]
                ]
            ]

    else
        li
            [ id (rowId idea.id)
            , class "dg-plan-idea-row is-current"
            , attribute "aria-current" "true"
            , tabindex 0
            , onRowKey (rowId idea.id) (realParts model)
            ]
            (case ( model.partDraft, model.reword ) of
                ( Just draft, _ ) ->
                    [ ideaHeading idea placed
                    , div [ class "dg-plan-draft" ]
                        [ Ui.labelled "Name of the new part"
                            (input [ id partNameId, type_ "text", value draft, placeholder "Name of the part, such as “Venue”", onInput PartDraft, onDraftKey AddPart ] [])
                        , p [] [ text "The idea becomes its first step. Leave the name empty and the idea itself is the part." ]
                        , div [ class "dg-choices" ]
                            [ button [ class "mod-cta", onClick AddPart ] [ text "Add part" ], button [ onClick Cancel ] [ text "Cancel" ] ]
                        ]
                    ]

                ( Nothing, Just draft ) ->
                    [ div [ class "dg-plan-draft" ]
                        [ Ui.labelled "Wording of the idea" (input [ id rewordId, type_ "text", value draft, onInput RewordDraft, onDraftKey FinishReword ] [])
                        , div [ class "dg-choices" ]
                            [ button [ class "mod-cta", onClick FinishReword ] [ text "Keep" ], button [ onClick Cancel ] [ text "Cancel" ] ]
                        ]
                    ]

                _ ->
                    [ ideaHeading idea placed
                    , div [ class "dg-choices is-parts" ]
                        (List.indexedMap (partChoice world idea) (realParts model)
                            ++ [ choice False "P" StartPart [ text "New part…" ] ]
                        )
                    , div [ class "dg-choices" ]
                        [ choice (idea.place == Step 0) "A" (Decide (Step 0)) [ text "Action" ]
                        , choice (idea.place == Note) "S" (Decide Note) [ text "Support note" ]
                        , choice (idea.place == Maybe_) "M" (Decide Maybe_) [ text "Maybe" ]
                        , choice (idea.place == Gone) "D" (Decide Gone) [ text "Delete" ]
                        , choice False "↵" StartReword [ text "Reword" ]
                        ]
                    ]
            )


ideaHeading : Idea -> String -> Html Msg
ideaHeading idea placed =
    div [ class "dg-plan-idea-heading" ]
        [ strong [] [ text idea.text ]
        , if isEarlier idea then
            span [] [ text "From an earlier plan" ]

          else
            text ""
        , if String.isEmpty placed then
            text ""

          else
            span [] [ text ("Now: " ++ placed) ]
        ]


{-| The keys reach nine parts; later ones are reached with Tab.
-}
partChoice : World -> Idea -> Int -> Part -> Html Msg
partChoice world idea index part =
    let
        name =
            [ span [] [ text (partTitle world part) ] ]
    in
    if index < 9 then
        choice (idea.place == Step part.key) (String.fromInt (index + 1)) (Decide (Step part.key)) name

    else
        button [ class "dg-choice", onClick (Decide (Step part.key)) ] name


choice : Bool -> String -> Msg -> List (Html Msg) -> Html Msg
choice on key msg name =
    button
        [ classList [ ( "dg-choice", True ), ( "is-on", on ) ]
        , attribute "aria-pressed" (Ui.boolAttribute on)
        , attribute "aria-keyshortcuts" key
        , tabindex -1
        , onClick msg
        ]
        (name ++ [ Html.kbd [ class "dg-choice-key", attribute "aria-hidden" "true" ] [ text key ] ])


placeName : World -> Model -> Place -> String
placeName world model place =
    case place of
        Undecided ->
            ""

        Step 0 ->
            "Action"

        Step key ->
            titleOf world model key

        IsPart _ ->
            "A part"

        Note ->
            "Support note"

        Maybe_ ->
            "Someday/Maybe"

        Gone ->
            "Deleted"


legend : World -> Html msg
legend world =
    let
        entry key name =
            div [] [ Html.dt [] [ Html.kbd [ class "dg-shortcut" ] [ text key ] ], Html.dd [] [ text name ] ]
    in
    Html.dl [ class "dg-inbox-legend dg-plan-legend" ]
        [ entry "1–9" "Into a part"
        , entry "P" "New part"
        , entry "↑ ↓" "Other idea"
        , entry "↵" "Reword it"
        , entry (modKey world "Z" "Z") "Undo"
        , entry (modKey world "↵" "Enter") "Next Actions"
        ]


{-| The Project the plan is for, and why: a new name, or one that exists already.
-}
viewWhy : Config msg -> World -> Model -> Html msg
viewWhy config world model =
    let
        view =
            Html.map config.toMsg

        existing =
            model.target |> Maybe.andThen (\projectId -> Data.findProject projectId world.projects)

        offers =
            if existing == Nothing then
                similarProjects world model.title

            else
                []

        field domId name current hint change =
            div [ class "dg-plan-field" ]
                [ label [ for domId ] [ text name ]
                , textarea [ id domId, rows 2, value current, placeholder hint, onInput change ] []
                ]
    in
    div [ class "dg-plan-why" ]
        [ view
            (div [ class "dg-plan-field" ]
                (case existing of
                    Just found ->
                        [ span [ class "dg-plan-field-name" ] [ text "Project" ]
                        , div [ class "dg-plan-project" ]
                            [ strong [] [ text (Hierarchy.breadcrumb world.projects found) ]
                            , span [ class "dg-muted" ] [ text "Already there: the plan only adds to it." ]
                            , if model.fixed then
                                text ""

                              else
                                button [ class "dg-flat-button", onClick NewProject ] [ text "Plan a new Project instead" ]
                            ]
                        ]

                    Nothing ->
                        [ label [ for titleId ] [ text "Project" ]
                        , div [ class "dg-plan-project" ]
                            (input [ id titleId, class "dg-plan-title", type_ "text", value model.title, placeholder "Name of the Project", onInput TitleChanged ] []
                                :: (if List.isEmpty offers then
                                        []

                                    else
                                        [ div [ class "dg-plan-offers" ]
                                            (span [ class "dg-muted" ] [ text "Or add to:" ]
                                                :: List.map (\offer -> button [ onClick (ChooseProject offer.id) ] [ text (Hierarchy.breadcrumb world.projects offer) ]) offers
                                            )
                                        ]
                                   )
                            )
                        ]
                )
            )
        , field purposeId "Purpose" config.purpose "Why does this Project exist?" config.purposeChanged
        , field "dg-plan-outcome" "Desired outcome" config.desiredOutcome "What is true when it is done?" config.outcomeChanged
        ]


{-| Open Projects the name may mean: those holding what is typed, then those that sound like it.
-}
similarProjects : World -> String -> List Project
similarProjects world title =
    let
        open =
            List.filter (\candidate -> ProjectStatus.isOpen candidate.status) world.projects

        holding =
            if String.length (String.trim title) < 3 then
                []

            else
                List.filter (\candidate -> Ui.matches title [ candidate.title ]) open |> List.sortBy (.title >> String.length)

        alike =
            Suggest.projects 3 { title = title, text = "" } world.projects
                |> List.filterMap (\projectId -> Data.findProject projectId open)
                |> List.filter (\candidate -> not (List.any (\found -> found.id == candidate.id) holding))
    in
    List.take 3 (holding ++ alike)


viewDirect : World -> Model -> Html Msg
viewDirect world model =
    case List.filter (\part -> part.key == 0) model.board.parts of
        root :: _ ->
            if List.isEmpty root.steps && List.isEmpty (already world root) then
                text ""

            else
                section [ class "dg-plan-part" ]
                    (header [] [ strong [] [ text "Directly in the Project" ], stepCount root ]
                        :: viewSteps world model root
                    )

        [] ->
            text ""


viewPart : World -> Model -> Int -> Part -> Html Msg
viewPart world model index part =
    let
        name =
            partTitle world part

        number =
            span [ class "dg-plan-part-number", attribute "aria-hidden" "true" ]
                [ text
                    (if index < 9 then
                        String.fromInt (index + 1)

                     else
                        ""
                    )
                ]
    in
    section [ class "dg-plan-part" ]
        (header []
            (case part.projectId of
                Just _ ->
                    [ number
                    , strong [] [ text name ]
                    , stepCount part
                    , span [ class "dg-plan-part-when" ] [ text (waitsFor world model part |> Maybe.withDefault "Active") ]
                    ]

                Nothing ->
                    [ number
                    , Ui.labelled "Name of the part"
                        (input [ id (partTitleId part.key), class "dg-plan-part-title", type_ "text", value part.title, onInput (RenamePart part.key) ] [])
                    , stepCount part
                    , Ui.labelled ("When " ++ name ++ " starts")
                        (select [ class "dg-plan-part-when dropdown", onInput (StartAfter part.key) ]
                            (option [ value "0", selected (part.after == 0) ] [ text "Starts now" ]
                                :: List.map
                                    (\other ->
                                        option [ value (String.fromInt other.key), selected (part.after == other.key) ] [ text ("After " ++ partTitle world other) ]
                                    )
                                    (List.filter (\other -> other.key /= part.key && not (waitsOn model part.key other)) (realParts model))
                            )
                        )
                    , button [ class "dg-flat-button", onClick (RemovePart part.key) ] (Ui.iconLabel "×" ("Take the part " ++ name ++ " apart"))
                    ]
            )
            :: viewSteps world model part
        )


{-| Whether a part waits, itself or through others, for the one with this key; choosing it would close a circle.
-}
waitsOn : Model -> Int -> Part -> Bool
waitsOn model key part =
    let
        walk left after =
            after /= 0
                && left > 0
                && (after == key || (List.filter (\other -> other.key == after) model.board.parts |> List.head |> Maybe.map (.after >> walk (left - 1)) |> Maybe.withDefault False))
    in
    walk (List.length model.board.parts) part.after


stepCount : Part -> Html msg
stepCount part =
    if List.isEmpty part.steps then
        text ""

    else
        span [ class "dg-muted" ]
            [ text
                (if part.projectId == Nothing then
                    Ui.plural (List.length part.steps) "step"

                 else
                    String.fromInt (List.length part.steps) ++ " new"
                )
            ]


{-| What a part has already, so nothing is planned twice: its open Actions, then its plan's later steps.
-}
already : World -> Part -> List ( String, String )
already world part =
    List.map (\action -> ( action.title, ActionStatus.label action.status )) (openActions world part)
        ++ List.map (\planned -> ( planned, "later" )) (plannedSteps world part)


viewAlready : World -> Part -> List (Html msg)
viewAlready world part =
    let
        found =
            already world part

        shown =
            4
    in
    List.map
        (\( title, state ) -> li [ class "dg-plan-step is-already" ] [ span [] [ text title ], span [ class "dg-plan-step-state" ] [ text state ] ])
        (List.take shown found)
        ++ (if List.length found > shown then
                [ li [ class "dg-plan-step is-already" ] [ text ("and " ++ String.fromInt (List.length found - shown) ++ " more") ] ]

            else
                []
           )


viewSteps : World -> Model -> Part -> List (Html Msg)
viewSteps world model part =
    let
        viewStep index idea =
            li [ class "dg-plan-step" ]
                [ span [] [ text idea.text ]
                , if index == 0 then
                    text ""

                  else
                    button [ id (upId idea.id), class "dg-flat-button", onClick (MoveUp idea.id) ] (Ui.iconLabel "↑" ("Move up " ++ idea.text))
                , button [ class "dg-flat-button", onClick (TakeOut idea.id) ] (Ui.iconLabel "×" ("Take out " ++ idea.text))
                ]

        rows =
            viewAlready world part ++ List.indexedMap viewStep (ideasIn part.steps model.board)
    in
    if List.isEmpty rows then
        [ p [ class "dg-plan-none" ] [ text "No steps yet." ] ]

    else
        [ ul [] rows ]


viewPlaced : String -> Place -> Model -> Html Msg
viewPlaced heading place model =
    case List.filter (\idea -> idea.place == place) model.board.ideas of
        [] ->
            text ""

        found ->
            section [ class "dg-plan-part" ]
                [ header [] [ strong [] [ text heading ] ]
                , ul []
                    (List.map
                        (\idea ->
                            li [ class "dg-plan-step" ]
                                [ span [] [ text idea.text ]
                                , button [ class "dg-flat-button", onClick (TakeOut idea.id) ] (Ui.iconLabel "×" ("Take out " ++ idea.text))
                                ]
                        )
                        found
                    )
                ]


viewEmpty : Model -> Html Msg
viewEmpty model =
    if List.all (\part -> part.key == 0 && List.isEmpty part.steps) model.board.parts then
        p [ class "dg-plan-hint" ]
            [ text "The plan grows here. Choose “New part” for an idea to start the first part, such as “Venue”; it becomes a sub-project. A small plan needs none: choose “Action” for a plain Action." ]

    else
        text ""


viewActions : Config msg -> World -> Model -> Html msg
viewActions config world model =
    let
        problems =
            missing world model

        shown part =
            if part.key == 0 then
                not (List.isEmpty part.steps)

            else
                isTouched part
    in
    div [ class "dg-plan" ]
        [ div [ id "dg-plan-main", class "dg-plan-main dg-plan-actions" ]
            [ div [ class "dg-plan-column" ]
                (div [ class "dg-plan-intro" ]
                    [ h3 [] [ text "What happens first?" ]
                    , p [] [ text "The first step of each part is ticked. Untick it, or tick more that can happen side by side. Word each so you could start on it right away. The rest waits in the plan, off your board." ]
                    ]
                    :: List.map (viewStart world model >> Html.map config.toMsg) (List.filter shown model.board.parts)
                )
            ]
        , div [ class "dg-plan-footer" ]
            [ div []
                [ p [] [ text (summary world model) ]
                , case problems of
                    [] ->
                        text ""

                    first :: rest ->
                        p [ classList [ ( "dg-plan-missing", True ), ( "is-pressed", model.pressed ) ], attribute "role" "status" ]
                            [ text
                                ("⚠ "
                                    ++ first.problem
                                    ++ (if List.isEmpty rest then
                                            ""

                                        else
                                            ", and " ++ String.fromInt (List.length rest) ++ " more"
                                       )
                                )
                            ]
                ]
            , button [ onClick config.back ] [ text "Back" ]
            , button [ id saveId, class "mod-cta", disabled config.saving, onClick config.forward ]
                [ text
                    (if config.saving then
                        "Saving…"

                     else if model.target == Nothing then
                        "Create the Project"

                     else
                        "Add to the Project"
                    )
                , shortcut (modKey world "↵" "Enter")
                ]
            ]
        ]


viewStart : World -> Model -> Part -> Html Msg
viewStart world model part =
    let
        name =
            if part.key == 0 then
                "Directly in the Project"

            else
                partTitle world part

        next =
            nextSteps world model part

        waits =
            waitsFor world model part

        underWay =
            part.key /= 0 && not (List.isEmpty (openActions world part))
    in
    section [ class "dg-plan-part is-start" ]
        (header [] [ strong [] [ text name ], Ui.maybeView waits (\why -> span [ class "dg-plan-part-when" ] [ text why ]) ]
            :: (case waits of
                    Just _ ->
                        [ p [ class "dg-plan-none" ]
                            [ text
                                ((if part.projectId == Nothing then
                                    "Goes to the Backlog until then"

                                  else
                                    "Stays as it is"
                                 )
                                    ++ (if List.isEmpty part.steps then
                                            ". No Next Action needed yet."

                                        else
                                            ", with " ++ Ui.plural (List.length part.steps) "step" ++ " in its plan. No Next Action needed yet."
                                       )
                                )
                            ]
                        ]

                    Nothing ->
                        [ if underWay then
                            p [ class "dg-plan-none" ] [ text "Already under way, so its new steps go to its plan. Tick one to do it now as well." ]

                          else
                            text ""
                        , ul [] (viewAlready world part ++ List.map (viewTick world model next) (ideasIn part.steps model.board))
                        ]
               )
        )


viewTick : World -> Model -> List Int -> Idea -> Html Msg
viewTick world model next idea =
    let
        on =
            List.member idea.id next

        context =
            contextOf idea.id model

        frequent =
            if String.isEmpty (Picker.query context) then
                Suggest.contexts 4 world.actions

            else
                []
    in
    li [ classList [ ( "dg-plan-tick", True ), ( "is-next", on ) ] ]
        (Ui.labelled ("Next Action: " ++ idea.text)
            (input [ type_ "checkbox", id (tickId idea.id), checked on, onCheck (Tick idea.id) ] [])
            :: (if on then
                    [ Ui.labelled "Wording of the Next Action"
                        (input [ id (wordingId idea.id), class "dg-plan-wording", type_ "text", value idea.text, placeholder "What is the very first thing to do?", onInput (Wording idea.id) ] [])
                    , Picker.view
                        (Picker.config { placeholder = "Context", label = identity, hint = always Nothing, tag = ContextMsg idea.id }
                            |> Picker.withInputId (contextId idea.id)
                        )
                        (contextSuggestions world context)
                        context
                    , if List.isEmpty frequent then
                        text ""

                      else
                        div [ class "dg-choices dg-plan-contexts" ]
                            (List.map (\offer -> button [ class "dg-choice", tabindex -1, onClick (UseContext idea.id offer) ] [ text offer ]) frequent)
                    ]

                else
                    [ label [ class "dg-plan-later", for (tickId idea.id) ] [ text idea.text, span [ class "dg-plan-step-state" ] [ text "later" ] ] ]
               )
        )


{-| While nothing is typed the chips offer the usual ones, so the list would only repeat them.
-}
contextSuggestions : World -> Picker String -> List String
contextSuggestions world picker =
    if Picker.selection picker /= Nothing || String.isEmpty (Picker.query picker) then
        []

    else
        Data.contexts world.actions |> List.filter (\context -> Ui.matches (Picker.query picker) [ context ]) |> List.take 8



-- KEYS


shortcut : String -> Html msg
shortcut keys =
    Html.kbd [ class "dg-shortcut", attribute "aria-hidden" "true" ] [ text keys ]


modKey : World -> String -> String -> String
modKey world onMac elsewhere =
    if world.mac then
        "⌘" ++ onMac

    else
        "Ctrl+" ++ elsewhere


{-| The single keys of the current idea. They count only on the idea itself, not on a button or field
in it, without a modifier, and a held key decides once.
-}
onRowKey : String -> List Part -> Html.Attribute Msg
onRowKey ownId parts =
    let
        decide key =
            case key of
                "p" ->
                    Decode.succeed StartPart

                "a" ->
                    Decode.succeed (Decide (Step 0))

                "s" ->
                    Decode.succeed (Decide Note)

                "m" ->
                    Decode.succeed (Decide Maybe_)

                "d" ->
                    Decode.succeed (Decide Gone)

                "enter" ->
                    Decode.succeed StartReword

                _ ->
                    case String.toInt key |> Maybe.andThen (\number -> List.head (List.drop (number - 1) (if number > 0 then parts else []))) of
                        Just part ->
                            Decode.succeed (Decide (Step part.key))

                        Nothing ->
                            Decode.fail "Not a key of the list"
    in
    custom "keydown"
        (Decode.map4 (\target_ key modified repeated -> { on = target_ == ownId && not modified, key = String.toLower key, repeated = repeated })
            (Decode.at [ "target", "id" ] Decode.string)
            (Decode.field "key" Decode.string)
            (anyModifier [ "metaKey", "ctrlKey", "altKey" ])
            (flag "repeat")
            |> Decode.andThen
                (\pressed ->
                    if not pressed.on then
                        Decode.fail "Not on the idea"

                    else if pressed.key == "arrowdown" then
                        Decode.succeed (Move 1)

                    else if pressed.key == "arrowup" then
                        Decode.succeed (Move -1)

                    else if pressed.repeated then
                        Decode.fail "Held down"

                    else
                        decide pressed.key
                )
            |> Decode.map (\message -> { message = message, stopPropagation = True, preventDefault = True })
        )


{-| Enter in a small field keeps what was typed and Escape leaves it.
-}
onDraftKey : Msg -> Html.Attribute Msg
onDraftKey keep =
    custom "keydown"
        (Decode.map2 Tuple.pair (Decode.field "key" Decode.string) (anyModifier [ "metaKey", "ctrlKey", "isComposing" ])
            |> Decode.andThen
                (\( key, modified ) ->
                    if modified then
                        Decode.fail "Not for the field"

                    else if key == "Enter" then
                        Decode.succeed { message = keep, stopPropagation = True, preventDefault = True }

                    else if key == "Escape" then
                        Decode.succeed { message = Cancel, stopPropagation = True, preventDefault = True }

                    else
                        Decode.fail "Text"
                )
        )


{-| ⌘Z, or Ctrl+Z elsewhere, outside a field: in one it undoes the typing, as always.
-}
onUndo : msg -> Html.Attribute msg
onUndo undo =
    custom "keydown"
        (Decode.map4 (\key modified shift tag -> String.toLower key == "z" && modified && not shift && not (List.member tag [ "INPUT", "TEXTAREA", "SELECT" ]))
            (Decode.field "key" Decode.string)
            (anyModifier [ "metaKey", "ctrlKey" ])
            (flag "shiftKey")
            (Decode.at [ "target", "tagName" ] Decode.string)
            |> Decode.andThen
                (\wanted ->
                    if wanted then
                        Decode.succeed { message = undo, stopPropagation = True, preventDefault = True }

                    else
                        Decode.fail "Another key"
                )
        )


anyModifier : List String -> Decoder Bool
anyModifier names =
    List.foldl (\name found -> Decode.map2 (||) (flag name) found) (Decode.succeed False) names


flag : String -> Decoder Bool
flag name =
    Decode.oneOf [ Decode.field name Decode.bool, Decode.succeed False ]
