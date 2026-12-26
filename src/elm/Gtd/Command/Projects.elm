module Gtd.Command.Projects exposing (Command(..), MenuEntry(..), encode)

{-| Commands the Projects surface alone is allowed to send.
-}

import Gtd.ActionStatus exposing (ActionStatus)
import Gtd.Command as Base
import Gtd.Id exposing (ActionId, ProjectId)
import Gtd.ProjectStatus exposing (ProjectStatus)
import Gtd.Settings as Settings
import Json.Encode as Encode


type Command
    = NewActionModal (Maybe ProjectId)
    | NewProjectModal (Maybe ProjectId) ProjectStatus
    | SetProjectSelection (Maybe ProjectId)
    | EditActionModal ActionId
    | SetActionStatus ActionId ActionStatus
    | SetActionFocus ActionId Bool
    | TrashAction ActionId
    | DelegateActionByEmail ActionId
    | DelegateActionToAgent ActionId
    | EditProjectModal ProjectId
    | SetProjectStatus ProjectId ProjectStatus
    | SetProjectFocus ProjectId Bool
    | SetProjectArea ProjectId String
    | MoveSubproject ProjectId ProjectStatus (Maybe ProjectId)
    | TrashProject ProjectId
    | TrashProjects (List ProjectId)
    | BatchProjectTagsModal (List ProjectId)
    | BatchProjectParentModal (List ProjectId)
    | ProjectDependenciesModal ProjectId
    | ImportActionsModal ProjectId
    | ImportSubprojectsModal ProjectId
    | LoadProjectDetail ProjectId
    | SetDesiredOutcome ProjectId String
    | AddDiaryEntry ProjectId String
    | CreateSupportNote ProjectId String
    | CreateSupportGroup ProjectId
    | ShowSupportMenu ProjectId String Float Float
    | ShowSupportGroupMenu ProjectId String Float Float
    | MoveSupportItem ProjectId String String (Maybe String)
    | MoveSupportGroup ProjectId String (Maybe String)
    | SetSupportSort String
    | LinkProjectFile ProjectId
    | AddProjectLink ProjectId String String
    | OpenLink String
    | OpenNoteLink String String
    | ReadSupportNote ProjectId String
    | UpdateSupportNote ProjectId String String
    | SaveProjectPreferences
        { columns : List ProjectStatus
        , showImages : Bool
        , columnsBy : Settings.ProjectColumnsBy
        , sections : Settings.ProjectSections
        }
    | OpenSomedayReview
    | OpenSitting ProjectId
    | DelegateProject ProjectId
    | ExportProject ProjectId
    | AnswerAgentQuestion String String String
    | StopAgentRun String
    | RerunAgentRun String
    | UpdateCodeRun String
    | PlanProject String
    | ChatAboutProject String
    | CreateProjectImage ProjectId
    | LinkLinearIssue ProjectId
    | UnlinkLinearIssue ProjectId
    | OrganiseIdea { projectId : String, path : String, text : String, as_ : String }
    | DeleteAgentRun String
    | OpenFile String
    | ShowChat String
    | ShowMenu Float Float (List MenuEntry)


type MenuEntry
    = MenuItem String Command
    | MenuSubmenu String (List MenuEntry)
    | MenuSeparator


encode : Command -> Encode.Value
encode command =
    Base.encode (toBase command)


toBase : Command -> Base.Command
toBase command =
    case command of
        NewActionModal projectId ->
            Base.NewActionModal projectId

        NewProjectModal parentId status ->
            Base.NewProjectModal parentId status

        SetProjectSelection projectId ->
            Base.SetProjectSelection projectId

        EditActionModal actionId ->
            Base.EditActionModal actionId

        SetActionStatus actionId status ->
            Base.SetActionStatus actionId status

        SetActionFocus actionId focus ->
            Base.SetActionFocus actionId focus

        TrashAction actionId ->
            Base.TrashAction actionId

        DelegateActionByEmail actionId ->
            Base.DelegateActionByEmail actionId

        DelegateActionToAgent actionId ->
            Base.DelegateActionToAgent actionId

        EditProjectModal projectId ->
            Base.EditProjectModal projectId

        SetProjectStatus projectId status ->
            Base.SetProjectStatus projectId status

        SetProjectFocus projectId focus ->
            Base.SetProjectFocus projectId focus

        SetProjectArea projectId area ->
            Base.SetProjectArea projectId area

        MoveSubproject projectId status beforeId ->
            Base.MoveSubproject projectId status beforeId

        TrashProject projectId ->
            Base.TrashProject projectId

        TrashProjects projectIds ->
            Base.TrashProjects projectIds

        BatchProjectTagsModal projectIds ->
            Base.BatchProjectTagsModal projectIds

        BatchProjectParentModal projectIds ->
            Base.BatchProjectParentModal projectIds

        ProjectDependenciesModal projectId ->
            Base.ProjectDependenciesModal projectId

        ImportActionsModal projectId ->
            Base.ImportActionsModal projectId

        ImportSubprojectsModal projectId ->
            Base.ImportSubprojectsModal projectId

        LoadProjectDetail projectId ->
            Base.LoadProjectDetail projectId

        SetDesiredOutcome projectId body ->
            Base.SetDesiredOutcome projectId body

        AddDiaryEntry projectId body ->
            Base.AddDiaryEntry projectId body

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

        LinkProjectFile projectId ->
            Base.LinkProjectFile projectId

        AddProjectLink projectId url title ->
            Base.AddProjectLink projectId url title

        OpenLink url ->
            Base.OpenLink url

        OpenNoteLink link sourcePath ->
            Base.OpenNoteLink link sourcePath

        ReadSupportNote projectId path ->
            Base.ReadSupportNote projectId path

        UpdateSupportNote projectId path body ->
            Base.UpdateSupportNote projectId path body

        SaveProjectPreferences preferences ->
            Base.SaveProjectPreferences preferences

        OpenSomedayReview ->
            Base.OpenSomedayReview

        OpenSitting projectId ->
            Base.OpenSitting projectId

        DelegateProject projectId ->
            Base.DelegateProject projectId

        ExportProject projectId ->
            Base.ExportProject projectId

        AnswerAgentQuestion runId questionId answer ->
            Base.AnswerAgentQuestion runId questionId answer

        StopAgentRun runId ->
            Base.StopAgentRun runId

        RerunAgentRun runId ->
            Base.RerunAgentRun runId

        UpdateCodeRun runId ->
            Base.UpdateCodeRun runId

        PlanProject projectId ->
            Base.PlanProject projectId

        ChatAboutProject projectId ->
            Base.ChatAboutProject projectId

        CreateProjectImage projectId ->
            Base.CreateProjectImage projectId

        LinkLinearIssue projectId ->
            Base.LinkLinearIssue projectId

        UnlinkLinearIssue projectId ->
            Base.UnlinkLinearIssue projectId

        OrganiseIdea idea ->
            Base.OrganiseIdea idea

        DeleteAgentRun runId ->
            Base.DeleteAgentRun runId

        OpenFile path ->
            Base.OpenFile path

        ShowChat path ->
            Base.ShowChat path

        ShowMenu x y entries ->
            Base.ShowMenu x y (List.map menuToBase entries)


menuToBase : MenuEntry -> Base.MenuEntry
menuToBase entry =
    case entry of
        MenuItem label command ->
            Base.MenuItem label (toBase command)

        MenuSubmenu label entries ->
            Base.MenuSubmenu label (List.map menuToBase entries)

        MenuSeparator ->
            Base.MenuSeparator
