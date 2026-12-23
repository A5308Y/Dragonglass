port module Feeds exposing (main)

{-| Triage for subscribed feeds.

This is the list the Inbox deliberately is not. Processing an Inbox Item is one
decision at a time against a two-minute budget, because every capture there was
put there on purpose. A feed sends far more than it is owed, so almost every Item
earns one verdict — gone — and only a few are worth clarifying.

So the list is the surface rather than a way into a processor: the Item's main step
(`mainStep`: reading its comments later, else the article) and Discard are on every row. In a wide pane the selected Item opens beside the list with its summary
and everything else it offers; a narrow one opens it in its row. `styles.css` shows one
of the two, by the pane's width. **Keep** acts on one Item immediately, sending it to
the Inbox to be clarified there later; there is no intermediate "marked" state to sweep
afterward. An Item can be discarded
on its own, or whole feeds and every open feed can be cleared in one press.
Nothing here is a vault file until it is kept, which is why discarding two
hundred rows is one write and can be undone.

-}

import Browser
import Browser.Dom
import Dict exposing (Dict)
import Gtd.Command.Feeds as Command exposing (Command)
import Gtd.Feed as Feed exposing (Feed, Feeds, Item)
import Gtd.Id exposing (FeedId, FeedItemKey)
import Kit.Host as Host exposing (Requests)
import Gtd.Ui as Ui
import Kit.Ui as Ui exposing (Key(..))
import Html exposing (Html, article, button, div, h2, h3, kbd, p, section, span, strong, text)
import Html.Attributes exposing (attribute, class, classList, disabled, id, tabindex)
import Html.Events exposing (onClick)
import Html.Keyed as Keyed
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Set exposing (Set)
import Task


port feedsToHost : Encode.Value -> Cmd msg


port feedsFromHost : (Decode.Value -> msg) -> Sub msg


{-| What a host reply should finish.
-}
type Pending
    = IgnoreReply
    | Working


type alias Model =
    { feeds : Feeds
    , collapsed : Set FeedId
    , expanded : Set FeedItemKey
    , -- The selected Item's place among the rows shown. The Item that takes the place of one
      -- that leaves is the next to look at, so the place is kept rather than the Item.
      selected : Int
    , controlsOpen : Bool
    , requests : Requests Pending
    , error : Maybe String
    }


type Msg
    = GotHost Decode.Value
    | ToggleCollapsed FeedId
    | ToggleExpanded FeedItemKey
    | ToggleControls
    | Select Int
    | Pressed Key
    | CollapseAll Bool
    | KeepOne FeedItemKey
    | ReadOne FeedItemKey Bool
    | DiscardOne FeedItemKey
    | DiscardSection FeedId
    | DiscardAll
    | Open String
    | Send Pending Command
    | Focused (Result Browser.Dom.Error ())


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , subscriptions = always (feedsFromHost GotHost)
        , view = view
        }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    case Decode.decodeValue (Decode.field "feeds" Feed.decoder) flags of
        Ok feeds ->
            ( initialModel feeds, Cmd.none )

        Err error ->
            ( { blank | error = Just (Decode.errorToString error) }, Cmd.none )


initialModel : Feeds -> Model
initialModel feeds =
    { feeds = feeds
    , collapsed = Set.empty
    , expanded = Set.empty
    , selected = 0
    , controlsOpen = False
    , requests = Host.noRequests
    , error = Nothing
    }


blank : Model
blank =
    initialModel Feed.empty


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            receiveHost value model

        ToggleCollapsed feedId ->
            ( keepSelection model { model | collapsed = toggle feedId model.collapsed }, Cmd.none )

        ToggleExpanded key ->
            ( { model | expanded = toggle key model.expanded }, Cmd.none )

        ToggleControls ->
            ( { model | controlsOpen = not model.controlsOpen }, Cmd.none )

        Select index ->
            ( { model | selected = index }, Cmd.none )

        Pressed key ->
            pressed key model

        CollapseAll collapse ->
            ( keepSelection model
                { model
                    | collapsed =
                        if collapse then
                            Set.fromList (List.map (.feed >> .id) (visibleSections model))

                        else
                            Set.empty
                }
            , Cmd.none
            )

        ReadOne key comments ->
            readOne key comments model

        KeepOne key ->
            keepOne key model

        DiscardOne key ->
            discardKeys [ key ] model

        DiscardSection feedId ->
            discardSection feedId model

        DiscardAll ->
            discardKeys (List.map (.item >> .key) (visibleRows model)) model

        Open url ->
            send IgnoreReply (Command.OpenLink url) model

        Send pending command ->
            send pending command model

        Focused _ ->
            ( model, Cmd.none )


{-| Sends one Item straight to the Inbox. Immediate, not marked-then-swept.
-}
keepOne : FeedItemKey -> Model -> ( Model, Cmd Msg )
keepOne key model =
    if busy model then
        ( model, Cmd.none )

    else
        send Working (Command.KeepItems [ key ]) model


{-| A reading Action for the Item's article, or with `True` for its comments, made
straight away: deciding to read it is the clarifying, so it skips the Inbox.
-}
readOne : FeedItemKey -> Bool -> Model -> ( Model, Cmd Msg )
readOne key comments model =
    if busy model then
        ( model, Cmd.none )

    else
        send Working (Command.ReadItem key comments) model


discardKeys : List FeedItemKey -> Model -> ( Model, Cmd Msg )
discardKeys keys model =
    if busy model || List.isEmpty keys then
        ( model, Cmd.none )

    else
        send Working (Command.DiscardItems keys) model


{-| The Items of one feed, and on to the first one after them.
-}
discardSection : FeedId -> Model -> ( Model, Cmd Msg )
discardSection feedId model =
    let
        first =
            visibleRows model
                |> List.indexedMap Tuple.pair
                |> List.filter (\( _, row ) -> row.feed.id == feedId)
                |> List.head
                |> Maybe.map Tuple.first
                |> Maybe.withDefault model.selected
    in
    if busy model then
        ( model, Cmd.none )

    else
        discardKeys (sectionKeys feedId model) { model | selected = first }


{-| A key pressed in the list or beside it: it is about the selected Item.
-}
pressed : Key -> Model -> ( Model, Cmd Msg )
pressed key model =
    case ( key, selectedRow model ) of
        ( Character "u", _ ) ->
            if model.feeds.undoCount > 0 && not (busy model) then
                send Working Command.UndoDiscard model

            else
                ( model, Cmd.none )

        ( _, Just row ) ->
            pressedOn row key model

        _ ->
            ( model, Cmd.none )


pressedOn : { feed : Feed, item : Item } -> Key -> Model -> ( Model, Cmd Msg )
pressedOn { feed, item } key model =
    let
        open url =
            if String.isEmpty url then
                ( model, Cmd.none )

            else
                send IgnoreReply (Command.OpenLink url) model
    in
    case key of
        ArrowDown ->
            ( model, focusRow (selectedIndex model + 1) model )

        ArrowUp ->
            ( model, focusRow (selectedIndex model - 1) model )

        Enter ->
            ( { model | expanded = toggle item.key model.expanded }, Cmd.none )

        Character "k" ->
            keepOne item.key model

        Character "r" ->
            if isWeb item.link then
                readOne item.key False model

            else
                ( model, Cmd.none )

        Character "t" ->
            if isWeb item.commentsUrl then
                readOne item.key True model

            else
                ( model, Cmd.none )

        Character "d" ->
            discardKeys [ item.key ] model

        Character "o" ->
            open item.link

        Character "c" ->
            open item.commentsUrl

        Character "s" ->
            discardSection feed.id model

        _ ->
            ( model, Cmd.none )


send : Pending -> Command -> Model -> ( Model, Cmd Msg )
send pending command model =
    let
        ( requestId, requests ) =
            Host.issue pending model.requests
    in
    ( { model | requests = requests }, feedsToHost (Host.envelope requestId (Command.encode command)) )


{-| Moves focus to a row by position. Walking off either end stays put.
-}
focusRow : Int -> Model -> Cmd Msg
focusRow index model =
    if index < 0 || index >= List.length (visibleRows model) then
        Cmd.none

    else
        Browser.Dom.focus (rowDomId index) |> Task.attempt Focused


{-| Focus after the list has shrunk: the row that took this position, or the new last one.
-}
focusNearest : Int -> Model -> Cmd Msg
focusNearest index model =
    let
        count =
            List.length (visibleRows model)
    in
    if count == 0 then
        -- Nothing is left to select, but U still works from here.
        Browser.Dom.focus mainId |> Task.attempt Focused

    else
        focusRow (min index (count - 1)) model


{-| The model after a change of what is listed, with the same Item selected if it is still there.
-}
keepSelection : Model -> Model -> Model
keepSelection before after =
    let
        index =
            selectedRow before
                |> Maybe.andThen (\row -> Dict.get row.item.key (rowIndexes after))
                |> Maybe.withDefault (selectedIndex before)
    in
    { after | selected = index }


busy : Model -> Bool
busy model =
    List.any ((==) Working) (Host.pending model.requests)


toggle : comparable -> Set comparable -> Set comparable
toggle value values =
    if Set.member value values then
        Set.remove value values

    else
        Set.insert value values



-- HOST EVENTS


type HostEvent
    = FeedsEvent Feeds
    | Replied Host.Outcome
    | FocusList


{-| Nothing here runs on its own, so a closing tab needs nothing stopped.
-}
receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    if Host.isClosing value then
        ( model, Cmd.none )

    else
        receiveHostEvent value model


receiveHostEvent : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHostEvent value model =
    case Decode.decodeValue hostEventDecoder value of
        Ok (FeedsEvent feeds) ->
            let
                present =
                    Feed.itemsOf feeds |> List.map .key |> Set.fromList
            in
            -- Expansion only means anything for an Item still on the list.
            ( keepSelection model { model | feeds = feeds, expanded = Set.intersect model.expanded present }, Cmd.none )

        Ok FocusList ->
            ( model, focusNearest (selectedIndex model) model )

        Ok (Replied outcome) ->
            let
                ( pending, requests ) =
                    Host.resolve outcome.requestId model.requests

                next =
                    { model | requests = requests }
            in
            case outcome.result of
                Err message ->
                    ( { next | error = Just message }, Cmd.none )

                Ok _ ->
                    ( { next | error = Nothing }
                    , if pending == Just Working then
                        -- The row that took this one's place should be the one now focused.
                        focusNearest next.selected next

                      else
                        Cmd.none
                    )

        Err error ->
            ( { model | error = Just (Decode.errorToString error) }, Cmd.none )



-- VIEW


type alias Section =
    { feed : Feed, items : List Item }


view : Model -> Html Msg
view model =
    div [ classList [ ( "dg-view dg-feeds-view", True ), ( "is-controls-open", model.controlsOpen ) ] ]
        [ if model.feeds.enabled && not (List.isEmpty model.feeds.feeds) then
            toolbar model

          else
            text ""
        , Ui.maybeView model.error (\message -> div [ class "dg-panel dg-error" ] [ text message ])
        , if not model.feeds.enabled then
            Ui.emptyStateWith Ui.Seedling
                "Feeds are switched off"
                "Turn them on in Dragonglass settings, then subscribe to a feed."
                [ button [ class "mod-cta", onClick (Send IgnoreReply Command.OpenSettings) ] [ text "Open settings" ] ]

          else if List.isEmpty model.feeds.feeds then
            Ui.emptyStateWith Ui.Seedling
                "No feeds yet"
                "Add one, and its Items appear here for triage."
                [ button [ class "mod-cta", onClick (Send IgnoreReply Command.AddFeed) ] [ text "Add feed…" ] ]

          else
            triage model
        ]


toolbar : Model -> Html Msg
toolbar model =
    let
        sections =
            visibleSections model

        -- What "Discard all" takes: collapsing a feed protects it.
        openCount =
            List.length (visibleRows model)

        allCollapsed =
            not (List.isEmpty sections)
                && List.all (\entry -> Set.member entry.feed.id model.collapsed) sections

        fetching =
            model.feeds.status == Feed.Fetching
    in
    div [ class "dg-toolbar dg-one-bar dg-feeds-toolbar" ]
        [ span [ class "dg-feeds-status" ]
            [ strong [ class "dg-feeds-unread" ] [ text (String.fromInt (Feed.totalUnread model.feeds) ++ " unread") ]
            , span [ classList [ ( "dg-feeds-fetched", True ), ( "is-failed", model.feeds.status == Feed.Failed ) ] ] [ text (Feed.statusText model.feeds) ]
            ]
        , Ui.moreToggle { open = model.controlsOpen, active = 0 } ToggleControls
        , if model.feeds.undoCount > 0 then
            button
                [ class "dg-feed-undo", disabled (busy model), onClick (Send Working Command.UndoDiscard) ]
                [ text ("Undo " ++ String.fromInt model.feeds.undoCount) ]

          else
            text ""
        , button
            [ class "dg-feed-discard-all dg-quiet-danger dg-bar-end"
            , disabled (openCount == 0 || busy model)
            , onClick DiscardAll
            ]
            [ text ("Discard all (" ++ String.fromInt openCount ++ ")") ]
        , button
            [ class "mod-cta", disabled fetching, onClick (Send Working Command.RefreshFeeds) ]
            [ text
                (if fetching then
                    "Fetching…"

                 else
                    "Fetch"
                )
            ]
        , div [ class "dg-more-controls" ]
            [ button
                [ disabled (List.isEmpty sections), onClick (CollapseAll (not allCollapsed)) ]
                [ text
                    (if allCollapsed then
                        "Expand feeds"

                     else
                        "Collapse feeds"
                    )
                ]
            , button [ onClick (Send IgnoreReply Command.AddFeed) ] [ text "Add feed…" ]
            , button [ onClick (Send IgnoreReply Command.OpenInbox) ] [ text "Open Inbox" ]
            ]
        ]


{-| The list, and beside it the selected Item.
-}
triage : Model -> Html Msg
triage model =
    let
        sections =
            visibleSections model
    in
    div [ class "dg-feeds-main", id mainId, tabindex -1, onMainKey ]
        (if List.isEmpty sections then
            [ Ui.emptyState Ui.Calm "All caught up" "Every subscribed feed has been kept or discarded." ]

         else
            [ div [ class "dg-feeds-side" ]
                [ div [ class "dg-feed-sections" ] (List.map (sectionView model (rowIndexes model)) sections)
                , Ui.keyLegend
                    [ ( "↑↓", "Move" )
                    , ( "T", "Comments later" )
                    , ( "R", "Read later" )
                    , ( "D", "Discard" )
                    , ( "K", "Keep" )
                    , ( "O", "Open" )
                    , ( "C", "Comments" )
                    , ( "S", "Discard feed" )
                    , ( "U", "Undo discard" )
                    ]
                ]
            , case selectedRow model of
                Just row ->
                    readingPane model row

                Nothing ->
                    div [ class "dg-feed-pane is-empty" ] [ p [] [ text "Every feed is collapsed." ] ]
            ]
        )


sectionView : Model -> Dict FeedItemKey Int -> Section -> Html Msg
sectionView model indexes entry =
    let
        collapsed =
            Set.member entry.feed.id model.collapsed

        count =
            String.fromInt (List.length entry.items)
    in
    section [ class "dg-feed-section", classList [ ( "is-collapsed", collapsed ) ] ]
        [ div [ class "dg-feed-section-header" ]
            [ button
                [ class "dg-feed-collapse dg-flat-button"
                , attribute "aria-expanded" (Ui.boolAttribute (not collapsed))
                , onClick (ToggleCollapsed entry.feed.id)
                ]
                (if collapsed then
                    Ui.iconLabel "▸" ("Expand " ++ entry.feed.title)

                 else
                    Ui.iconLabel "▾" ("Collapse " ++ entry.feed.title)
                )
            , h3 [ id ("dg-feed-heading-" ++ entry.feed.id) ] [ text entry.feed.title ]
            , span [ class "dg-count" ] [ text count ]
            , button
                [ class "dg-feed-discard dg-flat-button dg-quiet-danger"
                , disabled (busy model)
                , onClick (DiscardSection entry.feed.id)
                ]
                [ text ("Discard (" ++ count ++ ")") ]
            , Ui.maybeView (nonEmpty entry.feed.error) (\error -> span [ class "dg-feed-error" ] [ text ("Fetch failed: " ++ error) ])
            ]
        , if collapsed then
            text ""

          else
            Keyed.node "div"
                [ class "dg-feed-list", attribute "role" "list", attribute "aria-labelledby" ("dg-feed-heading-" ++ entry.feed.id) ]
                (List.map (\item -> ( item.key, rowView model indexes item )) entry.items)
        ]


rowView : Model -> Dict FeedItemKey Int -> Item -> Html Msg
rowView model indexes item =
    let
        index =
            Dict.get item.key indexes |> Maybe.withDefault 0

        expanded =
            Set.member item.key model.expanded
    in
    article
        [ classList [ ( "dg-feed-row", True ), ( "is-selected", index == selectedIndex model ), ( "is-expanded", expanded ) ]
        , attribute "role" "listitem"
        , id (rowDomId index)
        , tabindex 0

        -- Also when the focus goes to one of its buttons: what is pressed next is about this Item.
        , Html.Events.on "focusin" (Decode.succeed (Select index))
        , onItemKey
        ]
        [ div [ class "dg-feed-main" ]
            [ button [ class "dg-feed-title dg-flat-button", onClick (ToggleExpanded item.key) ] [ text item.title ]
            , span [ class "dg-feed-meta" ] [ text (itemMeta item) ]
            ]
        , div [ class "dg-feed-row-actions" ]
            [ stepButton { attributes = [ class "dg-feed-step" ], keys = False, short = True } model item (mainStep item)
            , button [ class "dg-quiet-danger", disabled (busy model), onClick (DiscardOne item.key) ] [ text "Discard" ]
            ]
        , if expanded then
            div [ class "dg-feed-detail" ]
                [ summaryView item
                , div [ class "dg-feed-detail-actions" ] (moreActions { keys = False } model item)
                ]

          else
            text ""
        ]


{-| The selected Item in full, beside the list.
-}
readingPane : Model -> { feed : Feed, item : Item } -> Html Msg
readingPane model { feed, item } =
    section [ class "dg-feed-pane", attribute "aria-labelledby" "dg-feed-pane-title", onItemKey ]
        [ div [ class "dg-feed-pane-body" ]
            [ h2 [ id "dg-feed-pane-title" ] [ text item.title ]
            , span [ class "dg-feed-meta" ]
                [ text ([ feed.title, item.author, item.age, site item.link ] |> List.filter (String.isEmpty >> not) |> String.join " · ") ]
            , summaryView item
            ]
        , div [ class "dg-feed-pane-actions" ]
            (button [ class "dg-quiet-danger", disabled (busy model), onClick (DiscardOne item.key) ] (keyed True "Discard" "D")
                :: moreActions { keys = True } model item
                ++ [ stepButton { attributes = [ class "mod-cta" ], keys = True, short = False } model item (mainStep item) ]
            )
        ]


summaryView : Item -> Html Msg
summaryView item =
    p [ class "dg-feed-summary" ]
        [ text
            (if String.isEmpty item.summary then
                "This Item carries no summary."

             else
                item.summary
            )
        ]


{-| What can become of an Item that isn't discarded.
-}
type Step
    = ReadComments
    | ReadArticle
    | Keep


{-| The step an Item gets the prominent button for: the comments are what is read most, then the
article. Keep is used least, so it leads only where there is nothing to read on the web.
-}
mainStep : Item -> Step
mainStep item =
    if isWeb item.commentsUrl then
        ReadComments

    else if isWeb item.link then
        ReadArticle

    else
        Keep


{-| `short` is for a row, which has little room beside the title.
-}
stepButton : { attributes : List (Html.Attribute Msg), keys : Bool, short : Bool } -> Model -> Item -> Step -> Html Msg
stepButton { attributes, keys, short } model item step =
    let
        ( message, name, key ) =
            case step of
                ReadComments ->
                    ( ReadOne item.key True
                    , if short then
                        "Comments later"

                      else
                        "Read comments later"
                    , "T"
                    )

                ReadArticle ->
                    ( ReadOne item.key False, "Read later", "R" )

                Keep ->
                    ( KeepOne item.key, "Keep", "K" )
    in
    button (disabled (busy model) :: onClick message :: attributes) (keyed keys name key)


{-| What an Item offers besides its main step and Discard.
-}
moreActions : { keys : Bool } -> Model -> Item -> List (Html Msg)
moreActions { keys } model item =
    [ button [ class "dg-feed-open", disabled (String.isEmpty item.link), onClick (Open item.link) ] (keyed keys "Open" "O")
    , Ui.maybeView (nonEmpty item.commentsUrl)
        (\url -> button [ onClick (Open url) ] (keyed keys "Comments" "C"))
    ]
        ++ ([ ReadArticle, Keep ]
                |> List.filter (\step -> step /= mainStep item && (step == Keep || isWeb item.link))
                |> List.map (stepButton { attributes = [], keys = keys, short = False } model item)
           )


{-| A button's words, and the key that does the same.
-}
keyed : Bool -> String -> String -> List (Html msg)
keyed shown name key =
    if shown then
        [ text name, kbd [ class "dg-shortcut", attribute "aria-hidden" "true" ] [ text key ] ]

    else
        [ text name ]


{-| The site an address is on: `https://www.example.org/a` is on `example.org`.
-}
site : String -> String
site url =
    if isWeb url then
        url
            |> String.split "/"
            |> List.drop 2
            |> List.head
            |> Maybe.withDefault ""
            |> (\host ->
                    if String.startsWith "www." host then
                        String.dropLeft 4 host

                    else
                        host
               )

    else
        ""


{-| Whether a reading Action can link to this address; the host checks it again.
-}
isWeb : String -> Bool
isWeb url =
    String.startsWith "https://" url || String.startsWith "http://" url


itemMeta : Item -> String
itemMeta item =
    [ item.age, item.author ] |> List.filter (String.isEmpty >> not) |> String.join " · "


{-| Keys on a row or on the open Item, also while one of its buttons has the focus; Enter
there presses the button. The arrows would scroll the list as well as move in it. With ⌘, Ctrl
or ⌥ a key is not ours: ⌘C copies.
-}
onItemKey : Html.Attribute Msg
onItemKey =
    Html.Events.preventDefaultOn "keydown"
        (Decode.map2 Tuple.pair (Decode.at [ "target", "tagName" ] Decode.string) plainKey
            |> Decode.andThen
                (\( tag, key ) ->
                    if tag == "BUTTON" && key == Enter then
                        Decode.fail "the button's own"

                    else
                        Decode.succeed ( Pressed key, key == ArrowDown || key == ArrowUp )
                )
        )


{-| Keys on the area around the list, which has the focus once nothing is left in it.
-}
onMainKey : Html.Attribute Msg
onMainKey =
    Html.Events.on "keydown"
        (Decode.at [ "target", "id" ] Decode.string
            |> Decode.andThen
                (\targetId ->
                    if targetId == mainId then
                        Decode.map Pressed plainKey

                    else
                        Decode.fail "key on something inside"
                )
        )


plainKey : Decoder Key
plainKey =
    Decode.map3 (\ctrl meta alt -> ctrl || meta || alt)
        (Decode.field "ctrlKey" Decode.bool)
        (Decode.field "metaKey" Decode.bool)
        (Decode.field "altKey" Decode.bool)
        |> Decode.andThen
            (\chord ->
                if chord then
                    Decode.fail "a chord"

                else
                    Ui.keyDecoder
            )


mainId : String
mainId =
    "dg-feeds-main"


rowDomId : Int -> String
rowDomId index =
    "dg-feed-row-" ++ String.fromInt index



-- QUERIES


{-| The feeds with unread Items, in subscription order.
-}
visibleSections : Model -> List Section
visibleSections model =
    model.feeds.feeds
        |> List.map (\feed -> { feed = feed, items = feed.items })
        |> List.filter (\entry -> not (List.isEmpty entry.items))


{-| Every focusable row, in the order the keyboard walks them.
-}
visibleRows : Model -> List { feed : Feed, item : Item }
visibleRows model =
    visibleSections model
        |> List.filter (\entry -> not (Set.member entry.feed.id model.collapsed))
        |> List.concatMap (\entry -> List.map (\item -> { feed = entry.feed, item = item }) entry.items)


{-| The selected place, held within the rows there are.
-}
selectedIndex : Model -> Int
selectedIndex model =
    clamp 0 (max 0 (List.length (visibleRows model) - 1)) model.selected


selectedRow : Model -> Maybe { feed : Feed, item : Item }
selectedRow model =
    visibleRows model |> List.drop (selectedIndex model) |> List.head


rowIndexes : Model -> Dict FeedItemKey Int
rowIndexes model =
    visibleRows model
        |> List.indexedMap (\index row -> ( row.item.key, index ))
        |> Dict.fromList


{-| The keys a section's Discard button would take — every Item currently shown in
that feed, collapsed or not, since discarding a specific feed is a deliberate act.
-}
sectionKeys : FeedId -> Model -> List FeedItemKey
sectionKeys feedId model =
    visibleSections model
        |> List.filter (\entry -> entry.feed.id == feedId)
        |> List.concatMap (.items >> List.map .key)


nonEmpty : String -> Maybe String
nonEmpty value =
    if String.isEmpty value then
        Nothing

    else
        Just value



-- DECODING


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "feeds" ->
                        Decode.map FeedsEvent (Decode.field "feeds" Feed.decoder)

                    "focus-list" ->
                        Decode.succeed FocusList

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )
