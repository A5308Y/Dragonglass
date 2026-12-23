module Gtd.Command.Brainstorm exposing (Command(..), encode)

{-| Commands the Brainstorm workflow alone is allowed to send.
-}

import Gtd.Command as Base
import Gtd.Id exposing (ActionId, ProjectId)
import Json.Encode as Encode


type Command
    = LoadProjectDetail ProjectId
    | SaveBrainstorm ActionId String (Maybe String) (Maybe String)
    | SaveProjectBrainstorm { projectId : String, purpose : String, desiredOutcome : String, ideas : String }
    | SaveStandaloneBrainstorm String String
    | SavePlan Base.ProjectPlan
    | ShuffleBrainstormWords
    | BrainstormMaterial String
    | FocusBrainstormIdeas Int Int
    | ShowProject ProjectId
      -- The Project's Support Material, as on the Project page.
    | OpenFile String
    | ShowChat String
    | OpenLink String
    | CreateSupportNote ProjectId String
    | CreateSupportGroup ProjectId
    | ShowSupportMenu ProjectId String Float Float
    | ShowSupportGroupMenu ProjectId String Float Float
    | MoveSupportItem ProjectId String String (Maybe String)
    | MoveSupportGroup ProjectId String (Maybe String)
    | SetSupportSort String
    | ReadSupportNote ProjectId String
    | UpdateSupportNote ProjectId String String
    | LinkProjectFile ProjectId
    | AddProjectLink ProjectId String String
      -- Asks the local model for more ideas and things to consider.
    | SuggestIdeas { topic : String, desiredOutcome : String, ideas : String, offered : List String }


encode : Command -> Encode.Value
encode command =
    Base.encode
        (case command of
            LoadProjectDetail projectId ->
                Base.LoadProjectDetail projectId

            SaveBrainstorm actionId ideas outcome purpose ->
                Base.SaveBrainstorm actionId ideas outcome purpose

            SaveProjectBrainstorm plan ->
                Base.SaveProjectBrainstorm plan

            SaveStandaloneBrainstorm topic ideas ->
                Base.SaveStandaloneBrainstorm topic ideas

            SavePlan plan ->
                Base.SavePlan plan

            ShuffleBrainstormWords ->
                Base.ShuffleBrainstormWords

            BrainstormMaterial projectId ->
                Base.BrainstormMaterial projectId

            FocusBrainstormIdeas start end ->
                Base.FocusBrainstormIdeas start end

            ShowProject projectId ->
                Base.ShowProject projectId

            OpenFile path ->
                Base.OpenFile path

            ShowChat path ->
                Base.ShowChat path

            OpenLink url ->
                Base.OpenLink url

            CreateSupportNote projectId title ->
                Base.CreateSupportNote projectId title

            CreateSupportGroup projectId ->
                Base.CreateSupportGroup projectId

            ShowSupportMenu projectId itemId x y ->
                Base.ShowSupportMenu projectId itemId x y

            ShowSupportGroupMenu projectId group x y ->
                Base.ShowSupportGroupMenu projectId group x y

            MoveSupportItem projectId itemId group beforeId ->
                Base.MoveSupportItem projectId itemId group beforeId

            MoveSupportGroup projectId group before ->
                Base.MoveSupportGroup projectId group before

            SetSupportSort sort ->
                Base.SetSupportSort sort

            ReadSupportNote projectId path ->
                Base.ReadSupportNote projectId path

            UpdateSupportNote projectId path body ->
                Base.UpdateSupportNote projectId path body

            LinkProjectFile projectId ->
                Base.LinkProjectFile projectId

            AddProjectLink projectId url title ->
                Base.AddProjectLink projectId url title

            SuggestIdeas fields ->
                Base.SuggestBrainstormIdeas fields
        )
