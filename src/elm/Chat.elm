port module Chat exposing (main)

{-| Conversations with ChatGPT on the user's plan. The list of conversations sits
beside the open one; each is a note the host reads and writes. A reply streams in as
plain text and is shown as rendered Markdown once the note holds it.
-}

import Browser
import Browser.Dom
import Gtd.Command.Chat as Command exposing (Command)
import Html exposing (Html, a, button, div, img, h2, h3, header, li, node, option, p, section, select, span, text, textarea, ul)
import Html.Attributes exposing (alt, attribute, class, classList, disabled, href, id, placeholder, rel, rows, selected, src, target, value)
import Html.Events exposing (onClick, onInput)
import Json.Decode as Decode exposing (Decoder)
import Json.Encode as Encode
import Kit.Host as Host exposing (Requests)
import Gtd.Ui as Ui
import Kit.Ui as Ui
import Task


port chatToHost : Encode.Value -> Cmd msg


port chatFromHost : (Decode.Value -> msg) -> Sub msg



-- STATE FROM THE HOST


type alias Turn =
    { role : String
    , text : String
    , model : String
    }


type alias Conversation =
    { path : String
    , title : String
    , turns : List Turn
    }


type alias Summary =
    { path : String
    , title : String
    , updated : String
    }


type alias State =
    { available : Bool
    , signedIn : Bool
    , account : String
    , models : List String
    , model : String
    , modelsError : String
    , effort : String
    , conversations : List Summary
    , current : Maybe Conversation
    , attached : List Attached
    , newChatFolder : String
    , sending : String
    }


{-| A note or picture attached to the conversation, sent with every reply. `path` is empty when the link
finds nothing. A Project's note is sent as the Project (its Actions and sub-projects), so it shows as one.
-}
type alias Attached =
    { link : String
    , title : String
    , path : String
    , kind : AttachedKind
    , images : Int
    , tooLarge : Int
    , tokens : Int
    , thumbnail : String
    }


type AttachedKind
    = NoteKind
    | ProjectKind
    | ImageKind



-- MODEL


type alias Model =
    { state : State
    , draft : String

    -- The question just sent, shown until the note holds it.
    , asked : Maybe String

    -- The reply arriving, and the conversation it belongs to.
    , streaming : Maybe { path : String, text : String }
    , requests : Requests ()
    , error : Maybe String

    -- In a narrow pane: the other conversations are unfolded.
    , listOpen : Bool
    }


type Msg
    = GotHost Decode.Value
    | Draft String
    | Submit
    | ChooseModel String
    | ChooseEffort String
    | Send Command
    | NewChat
    | OpenChat String
    | ToggleList
    | NoOp


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , subscriptions = \_ -> chatFromHost GotHost
        , view = view
        }


init : Decode.Value -> ( Model, Cmd Msg )
init flags =
    let
        ( state, error ) =
            case Decode.decodeValue stateDecoder flags of
                Ok decoded ->
                    ( decoded, Nothing )

                Err problem ->
                    ( emptyState, Just (Decode.errorToString problem) )
    in
    ( { state = state, draft = "", asked = Nothing, streaming = Nothing, requests = Host.noRequests, error = error, listOpen = False }, scrollToEnd )


emptyState : State
emptyState =
    { available = False
    , signedIn = False
    , account = ""
    , models = []
    , model = ""
    , modelsError = ""
    , effort = ""
    , conversations = []
    , current = Nothing
    , attached = []
    , newChatFolder = ""
    , sending = ""
    }



-- UPDATE


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        GotHost value ->
            if Host.isClosing value then
                ( model, Cmd.none )

            else
                receiveHost value model

        Draft draft ->
            ( { model | draft = draft }, Cmd.none )

        Submit ->
            let
                question =
                    String.trim model.draft
            in
            if question == "" || model.state.sending /= "" || model.state.model == "" then
                ( model, Cmd.none )

            else
                let
                    path =
                        Maybe.map .path model.state.current |> Maybe.withDefault ""

                    ( sent, cmd ) =
                        send (Command.Send { path = path, text = question, model = model.state.model }) model
                in
                ( { sent | draft = "", asked = Just question }, Cmd.batch [ cmd, scrollToEnd ] )

        ChooseModel chosen ->
            let
                state =
                    model.state
            in
            send (Command.SetModel chosen) { model | state = { state | model = chosen } }

        ChooseEffort chosen ->
            let
                state =
                    model.state
            in
            send (Command.SetEffort chosen) { model | state = { state | effort = chosen } }

        Send command ->
            send command model

        NewChat ->
            let
                ( sent, cmd ) =
                    send Command.New { model | listOpen = False }
            in
            ( sent, Cmd.batch [ cmd, Task.attempt (\_ -> NoOp) (Browser.Dom.focus inputId) ] )

        OpenChat path ->
            send (Command.Open path) { model | listOpen = False }

        ToggleList ->
            ( { model | listOpen = not model.listOpen }, Cmd.none )

        NoOp ->
            ( model, Cmd.none )


send : Command -> Model -> ( Model, Cmd Msg )
send command model =
    let
        ( requestId, requests ) =
            Host.issue () model.requests
    in
    ( { model | requests = requests, error = Nothing }, chatToHost (Host.envelope requestId (Command.encode command)) )


type HostEvent
    = StateEvent State
    | StreamEvent { path : String, text : String }
    | UnsentEvent String
    | Replied Host.Outcome


receiveHost : Decode.Value -> Model -> ( Model, Cmd Msg )
receiveHost value model =
    case Decode.decodeValue hostEventDecoder value of
        Ok (StateEvent state) ->
            ( { model
                | state = state
                , asked =
                    -- The question sent stays shown until the note holds it, or nothing is being answered any more.
                    if state.sending == "" || lastRole state == Just "user" then
                        Nothing

                    else
                        model.asked
                , streaming =
                    if state.sending == "" then
                        Nothing

                    else
                        model.streaming
              }
            , scrollToEnd
            )

        Ok (StreamEvent streaming) ->
            ( { model | streaming = Just streaming }, scrollToEnd )

        Ok (UnsentEvent question) ->
            ( { model | draft = putBack question model.draft, asked = Nothing }, Cmd.none )

        Ok (Replied outcome) ->
            let
                ( _, requests ) =
                    Host.resolve outcome.requestId model.requests
            in
            case outcome.result of
                Err message ->
                    ( { model | requests = requests, error = Just message, asked = Nothing }, Cmd.none )

                Ok _ ->
                    ( { model | requests = requests }, Cmd.none )

        Err problem ->
            ( { model | error = Just (Decode.errorToString problem) }, Cmd.none )


{-| A question no note holds goes back into the field, before anything typed since it was sent.
-}
putBack : String -> String -> String
putBack question draft =
    if String.trim draft == "" then
        question

    else
        question ++ "\n\n" ++ draft


lastRole : State -> Maybe String
lastRole state =
    state.current
        |> Maybe.andThen (\conversation -> List.reverse conversation.turns |> List.head)
        |> Maybe.map .role


scrollToEnd : Cmd Msg
scrollToEnd =
    Browser.Dom.getViewportOf turnsId
        |> Task.andThen (\viewport -> Browser.Dom.setViewportOf turnsId 0 viewport.scene.height)
        |> Task.attempt (\_ -> NoOp)


turnsId : String
turnsId =
    "dg-chat-turns"


inputId : String
inputId =
    "dg-chat-input"



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "dg-view dg-chat-view" ]
        (if not model.state.available then
            [ notice "Chat needs the desktop app for now: signing in to your ChatGPT plan works only there. Conversations are notes, so you can read them here as usual." ]

         else if not model.state.signedIn then
            [ Ui.emptyStateWith Ui.Talk
                "Chat with your ChatGPT plan"
                "Sign in with ChatGPT to chat here. Replies count toward your plan's usage, shared with Codex; each conversation is saved as a note."
                [ button [ class "mod-cta", onClick (Send Command.SignIn) ] [ text "Sign in with ChatGPT" ]
                , Ui.maybeView model.error errorView
                ]
            ]

         else
            [ conversationList model, conversationView model ]
        )


notice : String -> Html Msg
notice message =
    div [ class "dg-panel dg-chat-notice" ] [ p [] [ text message ] ]


errorView : String -> Html Msg
errorView message =
    div [ class "dg-panel dg-error", attribute "role" "alert" ] [ text ("⚠ " ++ message) ]


conversationList : Model -> Html Msg
conversationList model =
    let
        currentPath =
            Maybe.map .path model.state.current
    in
    section [ classList [ ( "dg-chat-list", True ), ( "is-open", model.listOpen ) ] ]
        [ -- Shown in a narrow pane, where it stands for the list.
          button [ class "dg-chat-switch", Ui.flat, attribute "aria-expanded" (Ui.boolAttribute model.listOpen), onClick ToggleList ]
            [ span [] [ text (Maybe.map .title model.state.current |> Maybe.withDefault "New chat") ]
            , span [ attribute "aria-hidden" "true" ]
                [ text
                    (if model.listOpen then
                        "▴"

                     else
                        "▾"
                    )
                ]
            , Ui.srOnly "Other conversations"
            ]
        , button [ class "dg-chat-new", onClick NewChat ] [ text "+ New chat" ]
        , h3 [ id "dg-chat-list-heading", class "dg-chat-list-heading" ] [ text "Conversations" ]
        , if List.isEmpty model.state.conversations then
            p [ class "dg-muted" ] [ text "None yet. Your chats will be listed here." ]

          else
            ul [ attribute "aria-labelledby" "dg-chat-list-heading" ]
                (List.map
                    (\summary ->
                        li []
                            [ button
                                [ classList [ ( "dg-chat-list-item", True ), ( "is-current", currentPath == Just summary.path ) ]
                                , Ui.flat
                                , onClick (OpenChat summary.path)
                                ]
                                [ span [ class "dg-chat-list-title" ] [ text summary.title ]
                                , span [ class "dg-chat-list-date" ] [ text summary.updated ]
                                ]
                            ]
                    )
                    model.state.conversations
                )
        ]


conversationView : Model -> Html Msg
conversationView model =
    let
        current =
            model.state.current

        path =
            Maybe.map .path current |> Maybe.withDefault ""

        turns =
            Maybe.map .turns current |> Maybe.withDefault []

        sendingHere =
            model.state.sending /= "" && (model.state.sending == path || path == "")

        streamed =
            case model.streaming of
                Just streaming ->
                    if streaming.path == path && sendingHere then
                        Just streaming.text

                    else
                        Nothing

                Nothing ->
                    Nothing

        unanswered =
            not sendingHere && model.asked == Nothing && (List.reverse turns |> List.head |> Maybe.map .role) == Just "user"
    in
    section [ class "dg-chat-main" ]
        [ header [ class "dg-chat-header" ]
            [ h2 [] [ text (Maybe.map .title current |> Maybe.withDefault "New chat") ]
            , Ui.maybeView current (\conversation -> button [ class "dg-chat-open-note", Ui.flat, onClick (Send (Command.OpenNote conversation.path)) ] [ text "Open note" ])
            , Ui.maybeView current
                (\conversation ->
                    button
                        [ class "dg-chat-open-note"
                        , Ui.flat
                        , disabled (model.state.sending /= "")
                        , onClick (Send (Command.MoveToProject conversation.path))
                        ]
                        [ text "Move to Project…" ]
                )
            , modelPicker model
            , effortPicker model
            , a [ class "dg-chat-usage", href usageUrl, target "_blank", rel "noopener" ] [ text "Usage in ChatGPT ↗" ]
            ]
        , div [ id turnsId, class "dg-chat-turns" ]
            (List.map (turnView path) turns
                ++ [ Ui.maybeView model.asked (\question -> turnView path { role = "user", text = question, model = "" })
                   , if sendingHere then
                        div [ class "dg-chat-turn is-assistant is-streaming" ]
                            [ div [ class "dg-chat-role" ] [ text "ChatGPT" ]
                            , case streamed of
                                Just partial ->
                                    if partial == "" then
                                        p [ class "dg-muted" ] [ text "Thinking…" ]

                                    else
                                        div [ class "dg-chat-streamed" ] [ text partial ]

                                Nothing ->
                                    p [ class "dg-muted" ] [ text "Thinking…" ]
                            ]

                     else
                        text ""
                   , if List.isEmpty turns && model.asked == Nothing && not sendingHere then
                        Ui.emptyState Ui.Talk "Ask anything" ("The conversation is saved as a note in " ++ model.state.newChatFolder ++ " once you send.")

                     else
                        text ""
                   ]
            )
        , Ui.maybeView model.error errorView
        , if unanswered && model.error == Nothing then
            div [ class "dg-chat-unanswered" ]
                [ span [] [ text "The last question has no answer yet." ]
                , button [ onClick (Send (Command.Retry { path = path, model = model.state.model })) ] [ text "Ask again" ]
                ]

          else if unanswered then
            div [ class "dg-chat-unanswered" ]
                [ button [ onClick (Send (Command.Retry { path = path, model = model.state.model })) ] [ text "Ask again" ] ]

          else
            text ""
        , attachedView path model.state.attached
        , composer model sendingHere
        ]


{-| The notes sent with every reply, read again each time, and what they add to each.
-}
attachedView : String -> List Attached -> Html Msg
attachedView chatPath attached =
    let
        total =
            List.sum (List.map .tokens attached)
    in
    div [ class "dg-chat-attached" ]
        [ span [ id "dg-chat-attached-heading", class "dg-chat-attached-heading" ]
            [ text
                (if List.isEmpty attached then
                    "Nothing attached"

                 else
                    "Attached · about " ++ tokenCount total ++ " per reply"
                )
            ]
        , ul [ class "dg-chat-attached-list", attribute "aria-labelledby" "dg-chat-attached-heading" ]
            (List.map (attachedChip chatPath) attached)
        , button [ class "dg-chat-attach", Ui.flat, onClick (Send (Command.Attach chatPath)) ] [ text "+ Attach note or picture…" ]
        ]


attachedChip : String -> Attached -> Html Msg
attachedChip chatPath note =
    li [ classList [ ( "dg-chat-chip", True ), ( "is-missing", note.path == "" ) ] ]
        [ if note.path == "" then
            span [ class "dg-chat-chip-title" ] [ text ("⚠ " ++ note.title ++ " (not found)") ]

          else
            button [ class "dg-chat-chip-title", Ui.flat, onClick (Send (Command.OpenNote note.path)) ]
                [ if note.thumbnail == "" then
                    text ""

                  else
                    img [ class "dg-chat-chip-thumb", src note.thumbnail, alt "" ] []
                , text
                    (case note.kind of
                        ProjectKind ->
                            "📁 Project " ++ note.title

                        ImageKind ->
                            "🖼 " ++ note.title

                        NoteKind ->
                            "📄 " ++ note.title
                    )
                , span [ class "dg-chat-chip-tokens" ] [ text (chipDetails note) ]
                ]
        , button [ class "dg-chat-chip-remove", Ui.flat, onClick (Send (Command.Detach { path = chatPath, link = note.link })) ]
            (Ui.iconLabel "✕" ("Detach " ++ note.title))
        ]


{-| What a chip adds to every reply: its size, the pictures that go with a note, and what stays unsent.
-}
chipDetails : Attached -> String
chipDetails note =
    let
        pictures count =
            if count == 1 then
                "1 picture"

            else
                String.fromInt count ++ " pictures"

        tooLarge =
            if note.tooLarge == 0 then
                []

            else if note.kind == ImageKind then
                [ "⚠ too large to send (over 5 MB)" ]

            else
                [ "⚠ " ++ pictures note.tooLarge ++ " too large to send" ]

        size =
            if note.kind == ImageKind && note.tooLarge > 0 then
                []

            else if note.images > 0 then
                [ "about " ++ tokenCount note.tokens ++ " with " ++ pictures note.images ]

            else
                [ (if note.kind == ImageKind then
                    "about "

                   else
                    ""
                  )
                    ++ tokenCount note.tokens
                ]
    in
    String.concat (List.map (\part -> " · " ++ part) (size ++ tooLarge))


tokenCount : Int -> String
tokenCount tokens =
    if tokens >= 1000 then
        String.fromInt (round (toFloat tokens / 1000)) ++ "k tokens"

    else
        String.fromInt tokens ++ " tokens"


{-| Where the remaining usage is shown (Settings → Usage). The plan route tells apps nothing about
it: no header, field or endpoint (checked against a real reply), only an error once a limit is hit.
-}
usageUrl : String
usageUrl =
    "https://chatgpt.com/#settings"


turnView : String -> Turn -> Html Msg
turnView sourcePath turn =
    let
        isUser =
            turn.role == "user"
    in
    div [ classList [ ( "dg-chat-turn", True ), ( "is-user", isUser ), ( "is-assistant", not isUser ) ] ]
        [ div [ class "dg-chat-role" ]
            [ text
                (if isUser then
                    "You"

                 else if turn.model == "" then
                    "ChatGPT"

                 else
                    "ChatGPT · " ++ turn.model
                )
            ]
        , node "dg-markdown"
            [ class "markdown-rendered dg-chat-text"
            , attribute "data-markdown" turn.text
            , attribute "data-source-path" sourcePath
            ]
            []
        ]


{-| How hard the model thinks before replying. More thinking is slower and uses more of the plan;
"Default thinking" leaves it to the model, which mostly doesn't think.
-}
effortPicker : Model -> Html Msg
effortPicker model =
    Ui.labelled "Thinking"
        (select [ class "dropdown dg-chat-effort", onInput ChooseEffort ]
            (List.map
                (\( effort, label ) -> option [ value effort, selected (effort == model.state.effort) ] [ text label ])
                [ ( "", "Default thinking" )
                , ( "low", "Low thinking" )
                , ( "medium", "Medium thinking" )
                , ( "high", "High thinking" )
                ]
            )
        )


modelPicker : Model -> Html Msg
modelPicker model =
    if model.state.modelsError /= "" then
        span [ class "dg-chat-models-error" ] [ text ("⚠ " ++ model.state.modelsError) ]

    else
        Ui.labelled "Model"
            (select [ class "dropdown dg-chat-model", onInput ChooseModel, disabled (List.isEmpty model.state.models) ]
                (List.map (\name -> option [ value name, selected (name == model.state.model) ] [ text name ]) model.state.models)
            )


composer : Model -> Bool -> Html Msg
composer model sendingHere =
    div [ class "dg-chat-composer" ]
        [ Ui.labelled "Your question"
            (textarea
                [ id inputId
                , class "dg-chat-input"
                , rows 3
                , placeholder "Ask ChatGPT… (⌘/Ctrl+Enter sends)"
                , value model.draft
                , onInput Draft
                , Ui.onModEnter Submit
                ]
                []
            )
        , if sendingHere then
            button [ class "dg-chat-stop", onClick (Send Command.Stop) ] [ text "■ Stop" ]

          else
            button
                [ class "mod-cta dg-chat-send"
                , onClick Submit
                , disabled (String.trim model.draft == "" || model.state.sending /= "" || model.state.model == "")
                ]
                [ text "Send" ]
        ]



-- DECODERS


hostEventDecoder : Decoder HostEvent
hostEventDecoder =
    Decode.field "type" Decode.string
        |> Decode.andThen
            (\kind ->
                case kind of
                    "chat" ->
                        Decode.map StateEvent (Decode.field "chat" stateDecoder)

                    "chat-stream" ->
                        Decode.map2 (\path streamed -> StreamEvent { path = path, text = streamed })
                            (Decode.field "path" Decode.string)
                            (Decode.field "text" Decode.string)

                    "chat-unsent" ->
                        Decode.map UnsentEvent (Decode.field "text" Decode.string)

                    "command-result" ->
                        Decode.map Replied Host.outcomeDecoder

                    _ ->
                        Decode.fail ("Unknown host event: " ++ kind)
            )


stateDecoder : Decoder State
stateDecoder =
    Decode.succeed State
        |> required "available" Decode.bool
        |> required "signedIn" Decode.bool
        |> required "account" Decode.string
        |> required "models" (Decode.list Decode.string)
        |> required "model" Decode.string
        |> required "modelsError" Decode.string
        |> required "effort" Decode.string
        |> required "conversations" (Decode.list summaryDecoder)
        |> required "current" (Decode.nullable conversationDecoder)
        |> required "attached" (Decode.list attachedDecoder)
        |> required "newChatFolder" Decode.string
        |> required "sending" Decode.string


attachedDecoder : Decoder Attached
attachedDecoder =
    Decode.succeed Attached
        |> required "link" Decode.string
        |> required "title" Decode.string
        |> required "path" Decode.string
        |> required "kind"
            (Decode.map
                (\kind ->
                    case kind of
                        "project" ->
                            ProjectKind

                        "image" ->
                            ImageKind

                        _ ->
                            NoteKind
                )
                Decode.string
            )
        |> required "images" Decode.int
        |> required "tooLarge" Decode.int
        |> required "tokens" Decode.int
        |> required "thumbnail" Decode.string


required : String -> Decoder a -> Decoder (a -> b) -> Decoder b
required name itemDecoder pipeline =
    Decode.map2 (<|) pipeline (Decode.field name itemDecoder)


summaryDecoder : Decoder Summary
summaryDecoder =
    Decode.map3 Summary
        (Decode.field "path" Decode.string)
        (Decode.field "title" Decode.string)
        (Decode.field "updated" Decode.string)


conversationDecoder : Decoder Conversation
conversationDecoder =
    Decode.map3 Conversation
        (Decode.field "path" Decode.string)
        (Decode.field "title" Decode.string)
        (Decode.field "turns"
            (Decode.list
                (Decode.map3 Turn
                    (Decode.field "role" Decode.string)
                    (Decode.field "text" Decode.string)
                    (Decode.field "model" Decode.string)
                )
            )
        )
