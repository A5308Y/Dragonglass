module Gtd.Ui exposing
    ( EmptyArt(..)
    , contextLabel
    , cssVariable
    , dueDate
    , followUp
    , emptyState
    , emptyStateWith
    , focusBadge
    , issuesView
    , moreToggle
    , projectLines
    )

{-| View helpers only Dragonglass has. The shared ones (keys, accessible names,
`onModEnter`, `flat`) are `Kit.Ui`; a view imports both as `Ui`:

    import Gtd.Ui as Ui
    import Kit.Ui as Ui

-}

import Gtd.Data exposing (Issue)
import Kit.Date as Date
import Html exposing (Html, div, h3, p, span, text)
import Html.Attributes exposing (attribute, class)
import Html.Events
import Kit.Ui


{-| The drawings an empty screen can show; each is one shape in `styles.css` (`.dg-empty-art`).
-}
type EmptyArt
    = Calm
    | Searching
    | Seedling
    | Talk
    | Star


{-| An empty screen: a calm drawing in the theme's accent, a title and a line saying what to do or
why it's empty. For whole views and columns, not for a one-line gap inside a section.
-}
emptyState : EmptyArt -> String -> String -> Html msg
emptyState art title line =
    emptyStateWith art title line []


{-| The same, ending in the button that gets out of it.
-}
emptyStateWith : EmptyArt -> String -> String -> List (Html msg) -> Html msg
emptyStateWith art title line controls =
    div [ class "dg-empty-state" ]
        ([ div [ class ("dg-empty-art " ++ artClass art), attribute "aria-hidden" "true" ] []
         , h3 [] [ text title ]
         , if line == "" then
            text ""

           else
            p [] [ text line ]
         ]
            ++ controls
        )


artClass : EmptyArt -> String
artClass art =
    case art of
        Calm ->
            "is-calm"

        Searching ->
            "is-searching"

        Seedling ->
            "is-seedling"

        Talk ->
            "is-talk"

        Star ->
            "is-star"


{-| The end of a phone's one bar: shows and hides what the bar leaves out, everything in
the header and toolbar that isn't its search or its main step (`.is-controls-open` in
`styles.css`). `active` counts the filters that are on, so a hidden one is still told.
Drawn on a phone only.
-}
moreToggle : { open : Bool, active : Int } -> msg -> Html msg
moreToggle { open, active } toggle =
    Html.button
        [ Html.Attributes.classList [ ( "dg-more-toggle", True ), ( "is-active", open ) ]
        , attribute "aria-expanded" (Kit.Ui.boolAttribute open)
        , Html.Events.onClick toggle
        ]
        [ text
            (if active > 0 then
                "More (" ++ String.fromInt active ++ ")"

             else
                "More"
            )
        ]


{-| Files whose GTD metadata could not be read, and why. Collapsed to a count; opened,
each file is listed with its problem and opens on a tap, so it can be fixed there.
-}
issuesView : (String -> msg) -> List Issue -> Html msg
issuesView openFile issues =
    if List.isEmpty issues then
        text ""

    else
        Html.node "details"
            [ class "dg-warning dg-issues" ]
            [ Html.node "summary"
                []
                [ text
                    (String.fromInt (List.length issues)
                        ++ (if List.length issues == 1 then
                                " GTD file has a problem."

                            else
                                " GTD files have problems."
                           )
                        ++ " Show which"
                    )
                ]
            , Html.ul [ class "dg-issues-list" ]
                (List.map
                    (\issue ->
                        Html.li []
                            [ Html.button [ class "dg-issue-file dg-flat-button", Html.Events.onClick (openFile issue.path) ] [ text issue.path ]
                            , span [ class "dg-issue-message" ] [ text issue.message ]
                            ]
                    )
                    (List.sortBy .path issues)
                )
            ]


{-| The mark of an Action in focus, said in words to screen readers; nothing otherwise.
A filled pill at the end of the title line (`.dg-focus-badge`), with the `dg-in-focus`
class on the card or row around it, so focus reads the same in every Action list.
Given whether to show it: only open Actions are drawn as in focus.
-}
focusBadge : Bool -> Html msg
focusBadge inFocus =
    if inFocus then
        span [ class "dg-focus-badge" ] [ span [ attribute "aria-hidden" "true" ] [ text "★ Focus" ], Kit.Ui.srOnly "In focus" ]

    else
        text ""


{-| An Action's Project below its title, given as the titles from the top-level Project down:
the top one marked 📁 on the first line, each sub-project on a line of its own, indented a
step further and marked ↳. The contents only, so a view can put them in a span or in a
button that opens the Project; the rest of the Action's details follow in one line.
-}
projectLines : List String -> List (Html msg)
projectLines titles =
    Kit.Ui.srOnly "Project: "
        :: List.indexedMap
            (\depth title ->
                span [ class "dg-project-level", cssVariable "--dg-depth" (String.fromInt depth) ]
                    (if depth == 0 then
                        [ span [ attribute "aria-hidden" "true" ] [ text "📁 " ], text title ]

                     else
                        [ span [ attribute "aria-hidden" "true" ] [ text "↳ " ], Kit.Ui.srOnly " > ", text title ]
                    )
            )
            titles


{-| A CSS custom property on an element. Elm's `style` assigns `node.style[name]`, which browsers
ignore for names starting with `--`, so it goes through the attribute. An element takes one of
these and no `style` beside it: each would overwrite the other.
-}
cssVariable : String -> String -> Html.Attribute msg
cssVariable name value =
    attribute "style" (name ++ ": " ++ value)


{-| A Waiting Action's follow-up. Like overdue, a reached one is said with a symbol and words,
not colour alone.
-}
followUp : String -> String -> Html msg
followUp today date =
    if date <= today then
        span [ class "is-follow-up-due" ] [ text ("⚑ Follow up since " ++ Date.display date) ]

    else
        span [] [ text ("Follow up " ++ Date.display date) ]


{-| An Action's due date (or a word for it) in a details line. Overdue is said with a symbol too,
not by colour alone, and looks the same in every view.
-}
dueDate : Bool -> String -> Html msg
dueDate overdue label =
    if overdue then
        span [ class "is-overdue" ] [ text ("⚠ " ++ label) ]

    else
        span [] [ text label ]


{-| An Action's context marked 📍, said in words to screen readers.
-}
contextLabel : String -> List (Html msg)
contextLabel context =
    [ span [ attribute "aria-hidden" "true" ] [ text "📍 " ], Kit.Ui.srOnly "Context: ", text context ]
