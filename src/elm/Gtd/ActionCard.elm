module Gtd.ActionCard exposing (Config, view)

{-| An Action card as the Action Board draws it (the same classes, so the same look),
for views that show Actions to choose from rather than to move: the tick box selects
the card, or, for a running Sitting, completes the Action (`done` then shows it ticked).
-}

import Gtd.Data as Data exposing (Action, Project)
import Gtd.Energy as Energy
import Gtd.Estimate as Estimate
import Gtd.Mode as Mode
import Gtd.Ui as Ui
import Kit.Date as Date
import Kit.Links as Links
import Kit.Ui as Ui
import Html exposing (Html, article, div, input, span, text)
import Html.Attributes exposing (attribute, checked, class, classList, disabled, type_)
import Html.Events exposing (onCheck)


type alias Config msg =
    { today : String
    , selected : Bool

    -- The Action is done: ticked, struck through, and no longer to be ticked.
    , done : Bool
    , select : Bool -> msg

    -- What the tick box is called for screen readers, e.g. "Focus on".
    , selectLabel : String

    -- The Project lines under the title, when it helps to name it: from the top down.
    , project : Maybe (List Project)
    , openUrl : String -> msg
    , openNote : String -> msg
    }


view : Config msg -> Action -> Html msg
view config action =
    let
        overdue =
            Maybe.map (\due -> due < config.today) action.due |> Maybe.withDefault False

        starred =
            action.focus && not config.done
    in
    article [ classList [ ( "dg-card", True ), ( "dg-choice-card", True ), ( "is-selected", config.selected ), ( "is-done", config.done ), ( "dg-in-focus", Data.inFocus action && not config.done ) ] ]
        [ div [ class "dg-card-title-row" ]
            [ Ui.labelled (config.selectLabel ++ ": " ++ action.title)
                (input [ type_ "checkbox", class "dg-card-done", checked (config.selected || config.done), disabled config.done, onCheck config.select ] [])
            , span [ class "dg-card-title dg-action-card-title" ]
                (Links.view { openUrl = config.openUrl, openNote = config.openNote } action.title)
            , Ui.focusBadge starred
            ]
        , Ui.maybeView config.project (\levels -> span [ class "dg-project-link dg-choice-card-project" ] (Ui.projectLines levels))
        , div [ class "dg-card-meta" ]
            [ Ui.maybeView action.context (\context -> span [] (Ui.contextLabel context))
            , Ui.maybeView (Data.scheduleText config.today action) (\schedule -> span [ class "dg-card-schedule" ] [ span [ attribute "aria-hidden" "true" ] [ text "🗓 " ], text schedule ])
            , Ui.maybeView action.mode Mode.badge
            , Ui.maybeView action.energy Energy.badge
            , Ui.maybeView action.estimate Estimate.badge
            , Ui.maybeView action.due
                (\due -> Ui.dueDate overdue (Date.display due))
            ]
        ]
