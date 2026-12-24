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
    , keyLegend
    , openFor
    , picture
    , plainTitle
    , projectLines
    , star
    , starred
    )

{-| View helpers only Dragonglass has. The shared ones (keys, accessible names,
`onModEnter`, `flat`) are `Kit.Ui`; a view imports both as `Ui`:

    import Gtd.Ui as Ui
    import Kit.Ui as Ui

-}

import Gtd.ActionStatus as ActionStatus
import Gtd.Data exposing (Action, Issue)
import Kit.Date as Date
import Kit.Links as Links
import Html exposing (Html, div, h3, img, p, span, text)
import Html.Attributes exposing (alt, attribute, class, src)
import Html.Events
import Kit.Ui


{-| A title as its links read, for a place that is itself a button.
-}
plainTitle : String -> String
plainTitle title =
    Links.segments title
        |> List.map
            (\segment ->
                case segment of
                    Links.Plain plain ->
                        plain

                    Links.Web link ->
                        link.label

                    Links.Note link ->
                        link.label
            )
        |> String.concat


{-| A Project's picture beside its Action, which the words name already. Nothing without one, and not loaded where
the styles leave it out.
-}
picture : String -> String -> Html msg
picture name url =
    if url == "" then
        text ""

    else
        img [ class name, attribute "loading" "lazy", alt "", src url ] []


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


{-| The keys a list understands, at the foot of the view. Touch screens don't show it.
-}
keyLegend : List ( String, String ) -> Html msg
keyLegend keys =
    Html.dl [ class "dg-key-legend" ]
        (List.map
            (\( key, name ) -> div [] [ Html.dt [] [ Html.kbd [ class "dg-shortcut" ] [ text key ] ], Html.dd [] [ text name ] ])
            keys
        )


{-| The mark of an Action in focus, said in words to screen readers; nothing otherwise.
A star at the end of the title line (`.dg-focus-badge`), with the `dg-in-focus`
class on the card or row around it, so focus reads the same in every Action list.
Given whether to show it: only open Actions are drawn as in focus.
-}
focusBadge : Bool -> Html msg
focusBadge inFocus =
    if inFocus then
        span [ class "dg-focus-badge" ] [ span [ attribute "aria-hidden" "true" ] [ text "★" ], Kit.Ui.srOnly "In focus" ]

    else
        text ""


{-| The star before the name of a Project in focus, where the pill would claim it for the Action.
-}
star : Html msg
star =
    span [ class "dg-star" ] [ span [ attribute "aria-hidden" "true" ] [ text "★ " ], Kit.Ui.srOnly "In focus: " ]


{-| A line of details from the host, where a ★ stands before a Project in focus.
-}
starred : String -> List (Html msg)
starred line =
    String.split "★ " line |> List.map text |> List.intersperse star


{-| An Action's Project below its title, given as the Projects from the top-level one down:
the top one marked 📁 on the first line, each sub-project on a line of its own, indented a
step further and marked ↳. One in focus has its star. The contents only, so a view can put them in a span or in a
button that opens the Project; the rest of the Action's details follow in one line.
-}
projectLines : List { level | title : String, focus : Bool } -> List (Html msg)
projectLines levels =
    Kit.Ui.srOnly "Project: "
        :: List.indexedMap
            (\depth { title, focus } ->
                span [ class "dg-project-level", cssVariable "--dg-depth" (String.fromInt depth) ]
                    (if depth == 0 then
                        [ if focus then
                            star

                          else
                            span [ class "dg-project-mark", attribute "aria-hidden" "true" ] [ text "📁 " ]
                        , text title
                        ]

                     else
                        [ span [ attribute "aria-hidden" "true" ] [ text "↳ " ], Kit.Ui.srOnly " > ", if focus then star else text "", text title ]
                    )
            )
            levels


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


{-| How long an old Next Action has been open, with a suggestion where there is room for one. Only a
hint: views show it like any other detail, without a symbol or a colour. An Action just ticked off
no longer has it.
-}
openFor : { suggest : Bool } -> Action -> Maybe String
openFor { suggest } action =
    if action.status /= ActionStatus.Next then
        Nothing

    else
        action.openFor
            |> Maybe.map
                (\age ->
                    case ( suggest, action.ageSuggestion ) of
                        ( True, Just suggestion ) ->
                            "Open for " ++ age ++ ", " ++ suggestion

                        _ ->
                            "Open for " ++ age
                )


{-| An Action's context marked 📍, said in words to screen readers.
-}
contextLabel : String -> List (Html msg)
contextLabel context =
    [ span [ attribute "aria-hidden" "true" ] [ text "📍 " ], Kit.Ui.srOnly "Context: ", text context ]
