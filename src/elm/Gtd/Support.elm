module Gtd.Support exposing
    ( Material
    , Msg
    , Request(..)
    , State
    , count
    , describe
    , follow
    , gotNoteBody
    , init
    , isEmpty
    , materialDecoder
    , noteCreated
    , summary
    , update
    , view
    )

{-| A Project's Support Material: its notes and files, the vault files it links, and the web
pages it refers to, in one list by group, with the pinned ones as cards on top. The Project
page's Support tab, the running Sitting and Brainstorm all show it through this module, so
they stay alike. The host decides what is in which group (`src/domain/support-material.ts`).

A surface keeps a `State` per Project, maps `Msg` into its own messages, and turns each
`Request` into its host command for that Project. Host replies come back through
`gotNoteBody` and `noteCreated`.

-}

import Dict exposing (Dict)
import Html exposing (Html, article, button, div, h3, header, img, input, node, option, section, select, span, text, textarea)
import Html.Attributes exposing (alt, attribute, class, classList, disabled, draggable, placeholder, selected, src, type_, value)
import Html.Events exposing (on, onClick, onInput)
import Json.Decode as Decode exposing (Decoder)
import Kit.Ui as Ui
import Set exposing (Set)


{-| What an item is, and therefore what opening it does.

  - `Chat`: a conversation note (`dragonglass: chat`), which also opens in the Chat view.
  - `Linked`: a file elsewhere in the vault; its `path` is empty when it no longer exists.

-}
type Kind
    = Note
    | Chat
    | Image
    | Attachment
    | Linked
    | Link


type alias Item =
    { id : String
    , title : String
    , kind : Kind
    , path : String
    , url : String
    , extension : String
    , fileKey : String
    , excerpt : String
    , preview : String
    , resourceUrl : String
    , changed : Float
    , changedOn : String
    }


type GroupKind
    = Loose
    | Folder
    | Subproject


type alias Group =
    { key : String, label : String, kind : GroupKind, items : List Item }


{-| `recent` are the notes changed last, sent while nothing is pinned.
-}
type alias Material =
    { projectId : String
    , sort : Sort
    , pinned : List Item
    , recent : List Item
    , groups : List Group
    }


type Sort
    = NewestFirst
    | ByName


{-| What is held while dragging, by item ID or group key.
-}
type Held
    = HeldItem String
    | HeldGroup String


{-| Where it would land: on a group, or before a pinned item or a group.
-}
type Target
    = OnGroup String
    | BeforePin String
    | BeforeGroup String


{-| `reading` is the path of the note or image shown beside the list, `editing` that of the note
being written, with its `draft`. `toggled` holds the groups folded or unfolded by hand, `whole`
the long ones shown to their end. `sort` is empty until it is changed here.
-}
type alias State =
    { reading : Maybe String
    , editing : Maybe String
    , bodies : Dict String String
    , draft : String
    , adding : String
    , find : String
    , sort : Maybe Sort
    , toggled : Set String
    , whole : Set String
    , toolsOpen : Bool
    , held : Maybe Held
    , target : Maybe Target
    }


init : State
init =
    { reading = Nothing
    , editing = Nothing
    , bodies = Dict.empty
    , draft = ""
    , adding = ""
    , find = ""
    , sort = Nothing
    , toggled = Set.empty
    , whole = Set.empty
    , toolsOpen = False
    , held = Nothing
    , target = Nothing
    }


type Msg
    = Open Item
    | CloseReader
    | BeginEdit String
    | DraftChanged String
    | CancelEdit
    | Save String
    | AddingChanged String
    | Add
    | FindChanged String
    | SortChanged String
    | ToggleGroup String
    | ShowWhole String
    | ToggleTools
    | Hold Held
    | HoverOver Target
    | LetGo
    | Drop Target
    | Ask Request
    | NoOp


{-| What the host should do for the Project. `ReadNote` answers with the note's body
(`gotNoteBody`) and `CreateNoteNamed` with the new note's path (`noteCreated`).

`MoveItem` names the item, the key of the group it goes to (or "pinned") and the pinned item it
goes before; `MoveGroup` the group and the one it goes before.

-}
type Request
    = OpenFile String
    | OpenChat String
    | OpenUrl String
    | ReadNote String
    | SaveNote String String
    | CreateNoteNamed String
    | LinkFile
    | AddLinkTo String String
    | CreateGroup
    | ShowItemMenu String Float Float
    | ShowGroupMenu String Float Float
    | MoveItem String String (Maybe String)
    | MoveGroup String (Maybe String)
    | RememberSort String


update : Msg -> State -> ( State, Maybe Request )
update msg state =
    case msg of
        Open item ->
            open item state

        CloseReader ->
            ( { state | reading = Nothing, editing = Nothing }, Nothing )

        BeginEdit path ->
            case Dict.get path state.bodies of
                Just body ->
                    ( { state | editing = Just path, draft = body }, Nothing )

                -- Not read yet: the draft starts from the body when it arrives, not from nothing.
                Nothing ->
                    ( state, Just (ReadNote path) )

        DraftChanged body ->
            ( { state | draft = body }, Nothing )

        CancelEdit ->
            ( { state | editing = Nothing }, Nothing )

        Save path ->
            ( { state | bodies = Dict.insert path state.draft state.bodies, editing = Nothing }
            , Just (SaveNote path state.draft)
            )

        AddingChanged words ->
            ( { state | adding = words }, Nothing )

        Add ->
            case toAdd state.adding of
                Nothing ->
                    ( state, Nothing )

                -- The title stays until the note is there, in case it can't be made.
                Just (NewNote title) ->
                    ( state, Just (CreateNoteNamed title) )

                Just (NewLink url title) ->
                    ( { state | adding = "" }, Just (AddLinkTo url title) )

        FindChanged words ->
            ( { state | find = words }, Nothing )

        SortChanged key ->
            ( { state | sort = Just (sortFromKey key) }, Just (RememberSort key) )

        ToggleGroup key ->
            ( { state
                | toggled =
                    if Set.member key state.toggled then
                        Set.remove key state.toggled

                    else
                        Set.insert key state.toggled
              }
            , Nothing
            )

        ShowWhole key ->
            ( { state | whole = Set.insert key state.whole }, Nothing )

        ToggleTools ->
            ( { state | toolsOpen = not state.toolsOpen }, Nothing )

        Hold held ->
            ( { state | held = Just held, target = Nothing }, Nothing )

        -- `dragover` repeats every few milliseconds, even standing still: the same state then, so nothing is redrawn.
        HoverOver target ->
            if state.held == Nothing || state.target == Just target then
                ( state, Nothing )

            else
                ( { state | target = Just target }, Nothing )

        LetGo ->
            ( { state | held = Nothing, target = Nothing }, Nothing )

        Drop target ->
            ( { state | held = Nothing, target = Nothing }, Maybe.andThen (dropped target) state.held )

        Ask request ->
            ( state, Just request )

        NoOp ->
            ( state, Nothing )


open : Item -> State -> ( State, Maybe Request )
open item state =
    let
        -- What is being written stays: another note can be opened once it is saved or cancelled.
        reader request =
            if state.editing /= Nothing then
                ( state, Nothing )

            else
                ( { state | reading = Just item.path }, request )
    in
    case item.kind of
        Note ->
            reader (Just (ReadNote item.path))

        Chat ->
            reader (Just (ReadNote item.path))

        Image ->
            reader Nothing

        Attachment ->
            ( state, Just (OpenFile item.path) )

        Linked ->
            if String.isEmpty item.path then
                ( state, Nothing )

            else
                ( state, Just (OpenFile item.path) )

        Link ->
            ( state, Just (OpenUrl item.url) )


dropped : Target -> Held -> Maybe Request
dropped target held =
    case ( held, target ) of
        ( HeldItem id, OnGroup key ) ->
            Just (MoveItem id key Nothing)

        ( HeldItem id, BeforePin before ) ->
            if id == before then
                Nothing

            else
                Just (MoveItem id pinnedKey (Just before))

        ( HeldGroup key, BeforeGroup before ) ->
            if key == before then
                Nothing

            else
                Just (MoveGroup key (Just before))

        _ ->
            Nothing


type Addition
    = NewNote String
    | NewLink String String


{-| What the one field for adding means: a web address, alone or after its title, or else a note's title.
-}
toAdd : String -> Maybe Addition
toAdd typed =
    let
        words =
            String.words typed

        address word =
            let
                lower =
                    String.toLower word
            in
            if String.startsWith "https://" lower || String.startsWith "http://" lower then
                Just word

            else if String.startsWith "www." lower then
                Just ("https://" ++ word)

            else
                Nothing
    in
    case List.reverse words of
        [] ->
            Nothing

        [ "" ] ->
            Nothing

        last :: before ->
            case address last of
                Just url ->
                    Just (NewLink url (String.join " " (List.reverse before)))

                Nothing ->
                    Just (NewNote (String.trim typed))


{-| A note's body, read by the host. A note being edited starts its draft from it.
-}
gotNoteBody : String -> String -> State -> State
gotNoteBody path body state =
    let
        firstRead =
            not (Dict.member path state.bodies)
    in
    { state
        | bodies = Dict.insert path body state.bodies
        , draft =
            if state.editing == Just path && firstRead then
                body

            else
                state.draft
    }


{-| A note was created: it opens for editing, and its body is read.
-}
noteCreated : String -> State -> ( State, Request )
noteCreated path state =
    if state.editing /= Nothing then
        ( { state | adding = "" }, ReadNote path )

    else
        ( { state | adding = "", reading = Just path, editing = Just path }, ReadNote path )


{-| Keeps the note shown beside the list, and what is being written in it, when its file was
moved or renamed: takes the material as it was and as it comes now.
-}
follow : Material -> Material -> State -> State
follow before after state =
    let
        moved path =
            allItems before
                |> List.filter (\item -> item.path == path && item.fileKey /= "")
                |> List.head
                |> Maybe.andThen (\item -> List.head (List.filter (\other -> other.fileKey == item.fileKey) (allItems after)))
                |> Maybe.map .path
                |> Maybe.withDefault path
    in
    case state.reading of
        Just path ->
            if moved path == path then
                state

            else
                { state
                    | reading = Just (moved path)
                    , editing = Maybe.map moved state.editing
                    , draft = retitled (fileName path) (fileName (moved path)) state.draft
                    , bodies =
                        case Dict.get path state.bodies of
                            Just body ->
                                Dict.insert (moved path) (retitled (fileName path) (fileName (moved path)) body) (Dict.remove path state.bodies)

                            Nothing ->
                                state.bodies
                }

        Nothing ->
            state


{-| The host renames a note's heading with its file, so what is held of the note follows.
-}
retitled : String -> String -> String -> String
retitled from to body =
    case String.lines (String.trimLeft body) of
        first :: rest ->
            if String.trimRight first == "# " ++ from then
                String.join "\n" (("# " ++ to) :: rest)

            else
                body

        [] ->
            body


{-| How many pieces of material there are, for a heading or a tab.
-}
count : Material -> Int
count material =
    List.length (allItems material)


isEmpty : Material -> Bool
isEmpty material =
    List.isEmpty (allItems material)


{-| What there is in one line: "3 files · 1 web link".
-}
describe : Material -> String
describe material =
    let
        part kinds singular pluralWord =
            case List.length (List.filter (\item -> List.member item.kind kinds) (allItems material)) of
                0 ->
                    Nothing

                1 ->
                    Just ("1 " ++ singular)

                n ->
                    Just (String.fromInt n ++ " " ++ pluralWord)

        parts =
            List.filterMap identity
                [ part [ Note, Chat, Image, Attachment ] "file" "files"
                , part [ Linked ] "linked file" "linked files"
                , part [ Link ] "web link" "web links"
                ]
    in
    if List.isEmpty parts then
        "Nothing yet"

    else
        String.join " · " parts


{-| Every item once: the recent notes may stand in their groups as well.
-}
allItems : Material -> List Item
allItems material =
    let
        grouped =
            List.concatMap .items material.groups

        ids =
            Set.fromList (List.map .id grouped)
    in
    material.pinned ++ List.filter (\item -> not (Set.member item.id ids)) material.recent ++ grouped


pinnedKey : String
pinnedKey =
    "pinned"



-- VIEW


view : Material -> State -> List (Html Msg)
view material state =
    [ section [ class "dg-detail-section dg-support" ]
        [ viewTools material state
        , case state.reading |> Maybe.andThen (shownInReader material state) of
            Just shown ->
                div [ class "dg-support-split" ]
                    [ div [ class "dg-support-beside" ] (viewList material state True)
                    , viewReader state shown
                    ]

            Nothing ->
                div [ class "dg-support-overview" ]
                    (viewCards material state ++ viewList material state False)
        ]
    ]


{-| One field to add, and what is used less often: on a narrow pane that waits behind "More".
-}
viewTools : Material -> State -> Html Msg
viewTools material state =
    let
        current =
            sortOf material state

        choice sort label =
            option [ value (sortKey sort), selected (current == sort) ] [ text label ]
    in
    div [ classList [ ( "dg-support-tools", True ), ( "is-tools-open", state.toolsOpen ) ] ]
        [ div [ class "dg-support-add" ]
            [ Ui.labelled "New note, or a link"
                (input
                    [ type_ "text"
                    , value state.adding
                    , placeholder "New note, or paste a link…"
                    , onInput AddingChanged
                    , Ui.onEnter { enter = Add, ignore = NoOp }
                    ]
                    []
                )
            , case toAdd state.adding of
                Just (NewNote _) ->
                    button [ onClick Add ] [ text "Add note" ]

                Just (NewLink _ _) ->
                    button [ onClick Add ] [ text "Add link" ]

                Nothing ->
                    text ""
            ]
        , div [ class "dg-support-more" ] [ Ui.moreToggle { open = state.toolsOpen, active = 0 } ToggleTools ]
        , div [ class "dg-support-extra" ]
            [ button [ onClick (Ask LinkFile) ] [ text "Link file…" ]
            , button [ onClick (Ask CreateGroup) ] [ text "New group…" ]
            , div [ class "dg-support-find" ]
                [ Ui.labelled "Find in the material" (input [ type_ "text", value state.find, placeholder "Find…", onInput FindChanged ] []) ]
            , Ui.labelled "Sort by"
                (select [ class "dropdown", onInput SortChanged ] [ choice NewestFirst "Recent first", choice ByName "By name" ])
            ]
        ]


{-| The pinned items as cards, or the notes changed last while nothing is pinned. Not while finding something.
-}
viewCards : Material -> State -> List (Html Msg)
viewCards material state =
    let
        cards label items extra =
            [ div [ class "dg-support-part" ]
                [ h3 [ class "dg-support-heading" ] [ text label, span [ class "dg-detail-count" ] [ text (String.fromInt (List.length items)) ] ]
                , div [ class "dg-support-cards" ] (List.map (viewCard state extra) items)
                ]
            ]
    in
    if finding state then
        []

    else if not (List.isEmpty material.pinned) then
        cards "Pinned" material.pinned True

    else if not (List.isEmpty material.recent) then
        cards "Recently changed" material.recent False

    else
        []


viewCard : State -> Bool -> Item -> Html Msg
viewCard state pinned item =
    article
        (classList
            [ ( "dg-support-card", True )
            , ( "is-drop-before", pinned && state.target == Just (BeforePin item.id) )
            , ( "is-held", state.held == Just (HeldItem item.id) )
            ]
            :: holdable (HeldItem item.id)
            ++ (if pinned then
                    dropTarget state (BeforePin item.id)

                else
                    []
               )
        )
        [ header []
            [ itemTitle item
            , span [ class "dg-support-date" ] [ text item.changedOn ]
            , itemMenu item
            ]
        , div [ class "dg-support-card-body" ]
            [ if item.kind == Image then
                img [ src item.resourceUrl, alt "", draggable "false" ] []

              else if not (String.isEmpty item.preview) then
                markdown item.path item.preview

              else
                span [ class "dg-muted" ] [ text (cardHint item) ]
            ]
        ]


{-| What a card without a preview says.
-}
cardHint : Item -> String
cardHint item =
    case item.kind of
        Note ->
            "This note is empty."

        Chat ->
            "This chat is empty."

        Image ->
            ""

        Attachment ->
            item.extension

        Linked ->
            missingOr item ("Linked from " ++ folderOr item)

        Link ->
            if String.isEmpty item.excerpt then
                item.url

            else
                item.excerpt


viewList : Material -> State -> Bool -> List (Html Msg)
viewList material state beside =
    let
        arranged =
            arrange material state

        found =
            List.filter (matches state) (allItems material)

        pins =
            if beside && not (List.isEmpty material.pinned) then
                [ div [ class "dg-support-group" ]
                    (div [ class "dg-list-band" ] [ h3 [] [ text "Pinned" ], bandCount material.pinned ]
                        :: List.map (viewRow state) material.pinned
                    )
                ]

            else
                []

        -- Read beside the list, the notes that only stood on their cards belong in it too.
        groups =
            if beside then
                List.map (withMissing material) material.groups

            else
                material.groups

        plain =
            case groups of
                [ only ] ->
                    List.isEmpty pins && only.kind == Loose

                _ ->
                    False

        filled =
            List.filter (\group -> group.kind == Folder || not (List.isEmpty group.items)) groups
    in
    if isEmpty material && List.isEmpty filled then
        [ div [ class "dg-support-none" ] [ text "Nothing here yet. Notes, files and links for this Project show up here." ] ]

    else if finding state then
        if List.isEmpty found then
            [ div [ class "dg-support-none" ] [ text ("Nothing matches “" ++ String.trim state.find ++ "”.") ] ]

        else
            [ div [ class "dg-support-part" ]
                [ partHeading beside "Found" (List.length found)
                , div [ class "dg-list" ] (List.map (viewRow state) (arranged found))
                ]
            ]

    else if List.isEmpty filled && List.isEmpty pins then
        []

    else
        [ div [ class "dg-support-part" ]
            [ partHeading beside
                (if List.isEmpty material.pinned && not (plain && not (List.isEmpty material.recent)) then
                    "All material"

                 else
                    "Everything else"
                )
                (List.sum (List.map (.items >> List.length) filled))
            , div [ class "dg-list" ]
                (pins
                    ++ (if plain then
                            List.concatMap (\group -> List.map (viewRow state) (arranged group.items)) filled

                        else
                            List.map (viewGroup material state) filled
                       )
                )
            ]
        ]


partHeading : Bool -> String -> Int -> Html Msg
partHeading hidden label n =
    if hidden then
        text ""

    else
        h3 [ class "dg-support-heading" ] [ text label, span [ class "dg-detail-count" ] [ text (String.fromInt n) ] ]


{-| The one plain list leaves out the notes on cards; without the cards it has them again.
-}
withMissing : Material -> Group -> Group
withMissing material group =
    if group.kind == Loose && List.length material.groups == 1 then
        { group | items = material.recent ++ group.items }

    else
        group


{-| Rows a long group shows before it is asked for the rest.
-}
groupLimit : Int
groupLimit =
    5


viewGroup : Material -> State -> Group -> Html Msg
viewGroup material state group =
    let
        -- A sub-project's material waits folded: it is that Project's own business.
        unfolded =
            Set.member group.key state.toggled == (group.kind == Subproject)

        items =
            arrange material state group.items

        -- One row more is no longer than the line that would offer it.
        shown =
            if Set.member group.key state.whole || List.length items <= groupLimit + 1 then
                items

            else
                List.take groupLimit items

        target =
            case state.held of
                Just (HeldGroup _) ->
                    if group.kind == Folder then
                        dropTarget state (BeforeGroup group.key)

                    else
                        []

                _ ->
                    dropTarget state (OnGroup group.key)
    in
    div
        (classList
            [ ( "dg-support-group", True )
            , ( "is-drop-on", state.target == Just (OnGroup group.key) )
            , ( "is-drop-before", state.target == Just (BeforeGroup group.key) )
            , ( "is-held", state.held == Just (HeldGroup group.key) )
            ]
            :: target
        )
        (div
            (class "dg-list-band"
                :: (if group.kind == Folder then
                        holdable (HeldGroup group.key)

                    else
                        []
                   )
            )
            [ button
                [ class "dg-support-fold dg-flat-button"
                , onClick (ToggleGroup group.key)
                , attribute "aria-expanded" (Ui.boolAttribute unfolded)
                ]
                [ span [ class "dg-support-icon", attribute "aria-hidden" "true" ]
                    [ text
                        (if unfolded then
                            "▾"

                         else
                            "▸"
                        )
                    ]
                , h3 [] [ text group.label ]
                , bandCount group.items
                ]
            , case group.kind of
                Loose ->
                    text ""

                Subproject ->
                    span [ class "dg-support-hint" ] [ text "Sub-project" ]

                Folder ->
                    button
                        [ class "dg-icon-button dg-flat-button dg-support-menu", Ui.onPointer (\x y -> Ask (ShowGroupMenu group.key x y)) ]
                        (Ui.iconLabel "•••" ("Actions for " ++ group.label))
            ]
            :: (if not unfolded then
                    []

                else
                    List.map (viewRow state) shown
                        ++ (if List.length shown < List.length items then
                                [ div [ class "dg-support-rest" ]
                                    [ button [ class "dg-list-toggle dg-flat-button", onClick (ShowWhole group.key) ]
                                        [ text ("Show " ++ String.fromInt (List.length items - List.length shown) ++ " more") ]
                                    ]
                                ]

                            else if List.isEmpty items then
                                [ div [ class "dg-support-rest dg-muted" ] [ text "Empty. Drag something here, or use “Move to” in its menu." ] ]

                            else
                                []
                           )
               )
        )


bandCount : List a -> Html msg
bandCount items =
    span [ class "dg-detail-count" ] [ text (String.fromInt (List.length items)) ]


viewRow : State -> Item -> Html Msg
viewRow state item =
    div
        (classList
            [ ( "dg-support-row", True )
            , ( "is-reading", item.path /= "" && state.reading == Just item.path )
            , ( "is-held", state.held == Just (HeldItem item.id) )
            ]
            :: holdable (HeldItem item.id)
        )
        [ itemIcon item
        , itemTitle item
        , span [ class "dg-support-excerpt" ] [ text (missingOr item item.excerpt) ]
        , span [ class "dg-support-date" ] [ text item.changedOn ]
        , itemMenu item
        ]


{-| The title is the button; in the styles it reaches over its whole row or card.
-}
itemTitle : Item -> Html Msg
itemTitle item =
    button [ class "dg-support-title dg-flat-button", onClick (Open item) ] [ text item.title ]


itemMenu : Item -> Html Msg
itemMenu item =
    button [ class "dg-icon-button dg-flat-button dg-support-menu", Ui.onPointer (\x y -> Ask (ShowItemMenu item.id x y)) ]
        (Ui.iconLabel "•••" ("Actions for " ++ item.title))


itemIcon : Item -> Html Msg
itemIcon item =
    let
        sign mark =
            span [ class "dg-support-icon", attribute "aria-hidden" "true" ] [ text mark ]
    in
    case item.kind of
        Note ->
            sign "▤"

        Chat ->
            sign "💬"

        Image ->
            span [ class "dg-support-icon" ] [ img [ src item.resourceUrl, alt "", attribute "loading" "lazy", draggable "false" ] [] ]

        Attachment ->
            span [ class "dg-support-icon dg-support-type" ] [ text (String.left 4 item.extension) ]

        Linked ->
            sign "↪"

        Link ->
            sign "↗"


missingOr : Item -> String -> String
missingOr item words =
    if item.kind == Linked && String.isEmpty item.path then
        "⚠ Missing"

    else
        words


folderOr : Item -> String
folderOr item =
    if String.isEmpty item.excerpt then
        "the vault"

    else
        item.excerpt


{-| What the reader shows. A note made just now isn't in the material yet, but is being written.
-}
type alias Shown =
    { path : String, title : String, item : Maybe Item, place : String }


shownInReader : Material -> State -> String -> Maybe Shown
shownInReader material state path =
    let
        place item =
            if List.any (\pinned -> pinned.id == item.id) material.pinned then
                "Pinned"

            else
                material.groups
                    |> List.filter (\group -> group.kind /= Loose && List.any (\other -> other.id == item.id) group.items)
                    |> List.head
                    |> Maybe.map .label
                    |> Maybe.withDefault ""
    in
    case List.filter (\item -> item.path == path && item.kind /= Linked) (allItems material) |> List.head of
        Just item ->
            Just { path = path, title = item.title, item = Just item, place = place item }

        Nothing ->
            if state.editing == Just path then
                Just { path = path, title = fileName path, item = Nothing, place = "" }

            else
                Nothing


viewReader : State -> Shown -> Html Msg
viewReader state shown =
    let
        editing =
            state.editing == Just shown.path

        is kind =
            Maybe.map .kind shown.item == Just kind

        facts =
            List.filter (String.isEmpty >> not)
                [ shown.place
                , case shown.item of
                    Just item ->
                        "changed " ++ item.changedOn

                    Nothing ->
                        "new"
                ]
    in
    article [ class "dg-support-reader" ]
        [ header []
            [ span [ class "dg-support-facts" ] [ text (String.join " · " facts) ]
            , if is Chat then
                button [ onClick (Ask (OpenChat shown.path)) ] [ text "Open in Chat" ]

              else
                text ""
            , if editing || is Image then
                text ""

              else
                button [ onClick (BeginEdit shown.path), disabled (not (Dict.member shown.path state.bodies)) ] [ text "Edit" ]
            , button [ onClick (Ask (OpenFile shown.path)) ]
                [ text
                    (if is Image then
                        "Open image"

                     else
                        "Open note"
                    )
                ]
            , Ui.maybeView shown.item itemMenu
            , if editing then
                text ""

              else
                button [ onClick CloseReader ] [ text "Close" ]
            ]
        , h3 [ class "dg-support-reader-title" ] [ text shown.title ]
        , div [ class "dg-support-reader-body" ] [ viewBody state shown editing ]
        ]


viewBody : State -> Shown -> Bool -> Html Msg
viewBody state shown editing =
    case ( editing, shown.item, Dict.get shown.path state.bodies ) of
        ( True, _, _ ) ->
            div []
                [ Ui.labelled ("Text of " ++ shown.title)
                    (textarea [ value state.draft, onInput DraftChanged, Ui.onModEnter (Save shown.path) ] [])
                , div [ class "dg-support-edit-actions" ]
                    [ button [ onClick CancelEdit ] [ text "Cancel" ]
                    , button [ class "mod-cta", onClick (Save shown.path) ] [ text "Save note" ]
                    ]
                ]

        ( False, Just item, body ) ->
            if item.kind == Image then
                img [ src item.resourceUrl, alt item.title ] []

            else
                noteText shown body

        ( False, Nothing, body ) ->
            noteText shown body


noteText : Shown -> Maybe String -> Html Msg
noteText shown body =
    case Maybe.map (withoutTitle shown.title) body of
        Just "" ->
            span [ class "dg-muted" ] [ text "This note is empty." ]

        Just content ->
            markdown shown.path content

        Nothing ->
            span [ class "dg-muted" ] [ text "Loading…" ]


{-| A note's text without the heading that repeats its title, which stands above it already.
-}
withoutTitle : String -> String -> String
withoutTitle title body =
    case String.lines (String.trim body) of
        first :: rest ->
            if String.trim first == "# " ++ title then
                String.trim (String.join "\n" rest)

            else
                String.trim body

        [] ->
            ""


markdown : String -> String -> Html msg
markdown path content =
    node "dg-markdown"
        [ class "dg-outcome markdown-rendered"
        , attribute "data-markdown" content
        , attribute "data-source-path" path
        ]
        []


{-| The first pieces of material as plain links, the pinned ones first and then the newest, for a
place beside the work; adding, reading and arranging stay in `view`.
-}
summary : Int -> Material -> List (Html Msg)
summary limit material =
    let
        pinned =
            Set.fromList (List.map .id material.pinned)

        rest =
            allItems material
                |> List.filter (\item -> not (Set.member item.id pinned))
                |> List.sortBy (\item -> negate item.changed)

        hint item =
            case item.kind of
                Note ->
                    "note"

                Chat ->
                    "chat"

                Image ->
                    "image"

                Attachment ->
                    item.extension

                Linked ->
                    "linked"

                Link ->
                    item.excerpt

        mark item =
            case item.kind of
                Link ->
                    "↗"

                Linked ->
                    "↪"

                Image ->
                    "▢"

                Attachment ->
                    "▢"

                _ ->
                    "▤"

        request item =
            case item.kind of
                Link ->
                    OpenUrl item.url

                Chat ->
                    OpenChat item.path

                _ ->
                    OpenFile item.path
    in
    (material.pinned ++ rest)
        |> List.filter (\item -> item.kind == Link || item.path /= "")
        |> List.take limit
        |> List.map
            (\item ->
                button [ class "dg-support-summary-row dg-flat-button", onClick (Ask (request item)) ]
                    [ span [ class "dg-support-summary-icon", attribute "aria-hidden" "true" ] [ text (mark item) ]
                    , span [ class "dg-support-summary-label" ] [ text item.title ]
                    , span [ class "dg-support-summary-hint" ] [ text (hint item) ]
                    ]
            )


{-| A path's last part, a note's without its `.md`.
-}
fileName : String -> String
fileName path =
    let
        name =
            path |> String.split "/" |> List.reverse |> List.head |> Maybe.withDefault path
    in
    if String.endsWith ".md" name then
        String.dropRight 3 name

    else
        name



-- FINDING AND SORTING


finding : State -> Bool
finding state =
    not (String.isEmpty (String.trim state.find))


matches : State -> Item -> Bool
matches state item =
    Ui.matches (String.trim state.find) [ item.title, item.preview, item.excerpt, item.url ]


sortOf : Material -> State -> Sort
sortOf material state =
    Maybe.withDefault material.sort state.sort


{-| The host sends each group with the newest first.
-}
arrange : Material -> State -> List Item -> List Item
arrange material state items =
    case sortOf material state of
        NewestFirst ->
            items

        ByName ->
            List.sortBy (.title >> String.toLower) items


sortKey : Sort -> String
sortKey sort =
    case sort of
        NewestFirst ->
            "recent"

        ByName ->
            "name"


sortFromKey : String -> Sort
sortFromKey key =
    if key == "name" then
        ByName

    else
        NewestFirst



-- DRAGGING


holdable : Held -> List (Html.Attribute Msg)
holdable held =
    [ draggable "true"
    , on "dragstart" (Decode.succeed (Hold held))
    , on "dragend" (Decode.succeed LetGo)
    ]


{-| Takes what is held, if it can land here. Something dragged in from elsewhere is left to Obsidian.
-}
dropTarget : State -> Target -> List (Html.Attribute Msg)
dropTarget state target =
    if Maybe.andThen (dropped target) state.held == Nothing then
        []

    else
        [ Ui.preventDefaultOn "dragover" (HoverOver target)
        , Ui.preventDefaultOn "drop" (Drop target)
        ]



-- DECODERS


{-| Reads the material out of the host's Project detail (`ElmProjectDetailDto`).
-}
materialDecoder : Decoder Material
materialDecoder =
    Decode.map5 Material
        (Decode.field "projectId" Decode.string)
        (Decode.at [ "support", "sort" ] (Decode.map sortFromKey Decode.string))
        (Decode.at [ "support", "pinned" ] (Decode.list itemDecoder))
        (Decode.at [ "support", "recent" ] (Decode.list itemDecoder))
        (Decode.at [ "support", "groups" ] (Decode.list groupDecoder))


groupDecoder : Decoder Group
groupDecoder =
    Decode.map4 Group
        (Decode.field "key" Decode.string)
        (Decode.field "label" Decode.string)
        (Decode.field "kind" (oneOf "group" [ ( "loose", Loose ), ( "folder", Folder ), ( "project", Subproject ) ]))
        (Decode.field "items" (Decode.list itemDecoder))


itemDecoder : Decoder Item
itemDecoder =
    let
        field name =
            Decode.field name Decode.string

        with next =
            Decode.map2 (|>) next
    in
    Decode.map4 Item
        (field "id")
        (field "title")
        (Decode.field "kind"
            (oneOf "item"
                [ ( "note", Note ), ( "chat", Chat ), ( "image", Image ), ( "attachment", Attachment ), ( "linked", Linked ), ( "link", Link ) ]
            )
        )
        (field "path")
        |> with (field "url")
        |> with (field "extension")
        |> with (field "fileKey")
        |> with (field "excerpt")
        |> with (field "preview")
        |> with (field "resourceUrl")
        |> with (Decode.field "changed" Decode.float)
        |> with (field "changedOn")


oneOf : String -> List ( String, a ) -> Decoder a
oneOf name choices =
    Decode.string
        |> Decode.andThen
            (\raw ->
                case List.filter (\( key, _ ) -> key == raw) choices of
                    ( _, found ) :: _ ->
                        Decode.succeed found

                    [] ->
                        Decode.fail ("Unknown support " ++ name ++ " kind: " ++ raw)
            )
