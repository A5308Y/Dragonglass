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
    | AnswerPhysicalInbox { empty : Bool, words : String }
    | AddPhotos
      -- The text in the photo asked about, and that text as corrected.
    | ReadPhotoText String
    | KeepPhotoText String String
    | OpenFile String
    | OpenView String
      -- All active Projects on one page.
    | OpenOverview
    | OpenSuggestion String
    | OpenUpkeep
    | CheckIn
    | AnswerCleanup { spot : String, answer : String }
    | StartSitting { actionId : String, minutes : Int }
    | PauseSitting
    | ResumeSitting
    | FinishSitting Bool
    | OpenContext String
    | Capture String
    | Finish String
    | EditAction String
      -- The next step a Project in focus lacks.
    | NewActionModal String
    | OpenMail String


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

            AnswerPhysicalInbox fields ->
                Base.AnswerPhysicalInbox fields

            AddPhotos ->
                Base.AddPhotos

            ReadPhotoText itemId ->
                Base.ReadPhotoText itemId

            KeepPhotoText itemId words ->
                Base.KeepPhotoText itemId words

            OpenFile path ->
                Base.OpenFile path

            OpenView view ->
                Base.OpenView view

            OpenOverview ->
                Base.OpenOverview

            OpenSuggestion id ->
                Base.OpenTodaySuggestion id

            OpenUpkeep ->
                Base.OpenUpkeep

            CheckIn ->
                Base.NewCheckIn

            AnswerCleanup fields ->
                Base.AnswerCleanup fields

            StartSitting fields ->
                Base.StartActionSitting fields

            PauseSitting ->
                Base.PauseSitting

            ResumeSitting ->
                Base.ResumeSitting

            FinishSitting done ->
                Base.FinishActionSitting done

            OpenContext context ->
                Base.OpenContext context

            Capture title ->
                Base.CaptureInboxItem title

            Finish actionId ->
                Base.SetActionStatus actionId ActionStatus.Done

            EditAction actionId ->
                Base.EditActionModal actionId

            NewActionModal projectId ->
                Base.NewActionModal (Just projectId)

            OpenMail itemId ->
                Base.OpenMail itemId
        )
