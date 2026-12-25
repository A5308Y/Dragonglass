module Gtd.Command.Inbox exposing (Command(..), Disposition(..), InboxInput, encode)

{-| Commands and processing choices owned by the Inbox surface.
-}

import Gtd.Command as Base
import Gtd.ActionStatus exposing (ActionStatus)
import Gtd.Energy exposing (Energy)
import Gtd.Id exposing (InboxItemId, ProjectId)
import Json.Encode as Encode


type Command
    = QuickCapture
    | OpenFile String
    | ReadInboxBody InboxItemId
      -- An existing Project's vision, to show while processing into it.
    | ReadDesiredOutcome ProjectId
      -- The Projects board with only the Projects that have an issue.
    | ShowProjectIssues
    | TrashInboxItem InboxItemId
      -- Several Items at once, with one Undo for all of them.
    | TrashInboxItems (List InboxItemId)
    | OpenMail InboxItemId
      -- A Next Action to review the pull request the Item links, then the Item is deleted.
    | ReviewPullRequest InboxItemId
    | ReadNewsletter InboxItemId
    | CreateLinearProject InboxItemId
    | ProcessInbox InboxItemId Disposition InboxInput
      -- Several Items into one Action, parked Project or reference.
    | CombineInboxItems (List InboxItemId) Disposition InboxInput
      -- Several Items, each into its own; of the input only the Project counts.
    | ProcessInboxItems InboxInput (List ( InboxItemId, Base.InboxDecision ))
      -- Asks the processing partner; the request is what the processor shows.
    | SuggestProcessing Encode.Value
      -- A recording's transcript, only to show.
    | TranscribeInboxItem InboxItemId
      -- The text in a photo, and that text as corrected.
    | ReadPhotoText InboxItemId
    | KeepPhotoText InboxItemId String


type Disposition
    = CreateNextAction
    | FileAsReference
    | ParkAsSomeday
    | ParkAsBacklog


type alias InboxInput =
    { projectId : Maybe ProjectId
    , projectTitle : String
    , desiredOutcome : String
    , nextAction : String
    , status : ActionStatus
    , context : String
    , mode : String
    , waitingSince : String
    , followUp : String
    , energy : Maybe Energy
    , estimate : Maybe Int
    , schedule : Maybe Base.ScheduleInput
    , fileOriginal : Bool
    }


encode : Command -> Encode.Value
encode command =
    Base.encode
        (case command of
            QuickCapture ->
                Base.QuickCapture

            OpenFile path ->
                Base.OpenFile path

            ReadInboxBody itemId ->
                Base.ReadInboxBody itemId

            ReadDesiredOutcome projectId ->
                Base.ReadDesiredOutcome projectId

            ShowProjectIssues ->
                Base.ShowProjectIssues

            TrashInboxItem itemId ->
                Base.TrashInboxItem itemId

            TrashInboxItems itemIds ->
                Base.TrashInboxItems itemIds

            OpenMail itemId ->
                Base.OpenMail itemId

            ReviewPullRequest itemId ->
                Base.ReviewPullRequest itemId

            ReadNewsletter itemId ->
                Base.ReadNewsletter itemId

            CreateLinearProject itemId ->
                Base.CreateLinearProject itemId

            ProcessInbox itemId disposition input ->
                Base.ProcessInbox itemId (dispositionToBase disposition) input

            CombineInboxItems itemIds disposition input ->
                Base.CombineInboxItems itemIds (dispositionToBase disposition) input

            ProcessInboxItems project decisions ->
                Base.ProcessInboxItems project decisions

            SuggestProcessing request ->
                Base.SuggestProcessing request

            TranscribeInboxItem itemId ->
                Base.TranscribeInboxItem itemId

            ReadPhotoText itemId ->
                Base.ReadPhotoText itemId

            KeepPhotoText itemId words ->
                Base.KeepPhotoText itemId words
        )


dispositionToBase : Disposition -> Base.Disposition
dispositionToBase disposition =
    case disposition of
        CreateNextAction ->
            Base.CreateNextAction

        FileAsReference ->
            Base.FileAsReference

        ParkAsSomeday ->
            Base.ParkAsSomeday

        ParkAsBacklog ->
            Base.ParkAsBacklog
