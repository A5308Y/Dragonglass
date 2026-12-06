module Gtd.Command.Chat exposing (Command(..), encode)

{-| Commands owned by the Chat surface.
-}

import Gtd.Command as Base
import Json.Encode as Encode


type Command
    = SignIn
    | Open String
    | New
    | Send { path : String, text : String, model : String }
    | Retry { path : String, model : String }
    | Stop
    | SetModel String
    | SetEffort String
    | Attach String
    | Detach { path : String, link : String }
    | MoveToProject String
    | OpenNote String


encode : Command -> Encode.Value
encode command =
    Base.encode
        (case command of
            SignIn ->
                Base.ChatSignIn

            Open path ->
                Base.OpenChat path

            New ->
                Base.NewChat

            Send fields ->
                Base.SendChat fields

            Retry fields ->
                Base.RetryChat fields

            Stop ->
                Base.StopChat

            SetModel model ->
                Base.SetChatModel model

            SetEffort effort ->
                Base.SetChatEffort effort

            Attach path ->
                Base.AttachChatNote path

            Detach fields ->
                Base.DetachChatNote fields

            MoveToProject path ->
                Base.MoveChatToProject path

            OpenNote path ->
                Base.OpenFile path
        )
