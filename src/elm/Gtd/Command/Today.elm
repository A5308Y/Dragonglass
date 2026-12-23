module Gtd.Command.Today exposing (Command(..), encode)

{-| Commands owned by Today and Decide.
-}

import Gtd.ActionStatus as ActionStatus
import Gtd.Command as Base
import Json.Encode as Encode


type Command
    = Decide { key : String, choice : String, words : String, context : String }
    | PutOff String
    | Undo
    | OpenView String
    | OpenSuggestion
    | OpenContext String
    | Capture String
    | Finish String
    | EditAction String


encode : Command -> Encode.Value
encode command =
    Base.encode
        (case command of
            Decide fields ->
                Base.Decide fields

            PutOff key ->
                Base.PutOffDecision key

            Undo ->
                Base.UndoDecision

            OpenView view ->
                Base.OpenView view

            OpenSuggestion ->
                Base.OpenFirstSuggestion

            OpenContext context ->
                Base.OpenContext context

            Capture title ->
                Base.CaptureInboxItem title

            Finish actionId ->
                Base.SetActionStatus actionId ActionStatus.Done

            EditAction actionId ->
                Base.EditActionModal actionId
        )
