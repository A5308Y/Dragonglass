module Gtd.Command.Sitting exposing (Command(..), encode)

{-| Commands the Sitting view alone is allowed to send.
-}

import Gtd.Checklist exposing (MarkState)
import Gtd.Command as Base
import Gtd.Id exposing (ActionId, ProjectId)
import Gtd.SittingOutcome exposing (SittingOutcome)
import Json.Encode as Encode


type Command
    = StartSitting { projectId : ProjectId, intention : String, focusActionIds : List ActionId, minutes : Int }
    | PauseSitting
    | ResumeSitting
    | FinishSitting (Maybe SittingOutcome) String
    | DiscardSitting
    | SetSittingNotes String
    | LogSitting { projectId : ProjectId, start : String, minutes : Int, intention : String, outcome : Maybe SittingOutcome, reflection : String }
      -- "off", "ticking" or "folder".
    | SetSound String
    | RefreshWorkBalance
    | OpenLink String
    | OpenNoteLink String String
    | CompleteSittingAction ActionId
    | ShowProject ProjectId
    | StartChecklistSitting { path : String, intention : String, minutes : Int }
    | StartFocusSitting { intention : String, focusActionIds : List ActionId, minutes : Int }
    | MarkChecklistItem { runId : String, key : String, state : MarkState }
    | OpenChecklistRun String
      -- The session's Support Material, as on the Project page.
    | OpenFile String
    | ShowChat String
    | CreateSupportNote ProjectId String
    | CreateSupportFolder ProjectId String
    | ReadSupportNote ProjectId String
    | UpdateSupportNote ProjectId String String
    | LinkProjectFile ProjectId
    | UnlinkProjectFile ProjectId String
    | AddProjectLink ProjectId String String
    | RemoveProjectLink ProjectId String


encode : Command -> Encode.Value
encode command =
    Base.encode
        (case command of
            StartSitting fields ->
                Base.StartSitting fields

            PauseSitting ->
                Base.PauseSitting

            ResumeSitting ->
                Base.ResumeSitting

            FinishSitting outcome reflection ->
                Base.FinishSitting outcome reflection

            DiscardSitting ->
                Base.DiscardSitting

            SetSittingNotes notes ->
                Base.SetSittingNotes notes

            LogSitting fields ->
                Base.LogSitting fields

            SetSound sound ->
                Base.SetSittingSound sound

            RefreshWorkBalance ->
                Base.RefreshWorkBalance

            OpenLink url ->
                Base.OpenLink url

            OpenNoteLink link sourcePath ->
                Base.OpenNoteLink link sourcePath

            CompleteSittingAction actionId ->
                Base.CompleteSittingAction actionId

            ShowProject projectId ->
                Base.ShowProject projectId

            StartChecklistSitting fields ->
                Base.StartChecklistSitting fields

            StartFocusSitting fields ->
                Base.StartFocusSitting fields

            MarkChecklistItem fields ->
                Base.MarkChecklistItem fields

            OpenChecklistRun runId ->
                Base.OpenChecklistRun runId

            OpenFile path ->
                Base.OpenFile path

            ShowChat path ->
                Base.ShowChat path

            CreateSupportNote projectId title ->
                Base.CreateSupportNote projectId title

            CreateSupportFolder projectId path ->
                Base.CreateSupportFolder projectId path

            ReadSupportNote projectId path ->
                Base.ReadSupportNote projectId path

            UpdateSupportNote projectId path body ->
                Base.UpdateSupportNote projectId path body

            LinkProjectFile projectId ->
                Base.LinkProjectFile projectId

            UnlinkProjectFile projectId link ->
                Base.UnlinkProjectFile projectId link

            AddProjectLink projectId url title ->
                Base.AddProjectLink projectId url title

            RemoveProjectLink projectId entry ->
                Base.RemoveProjectLink projectId entry
        )
