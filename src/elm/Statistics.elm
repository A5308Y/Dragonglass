port module Statistics exposing (main)

{-| What got done over the last year and which views were used, drawn: a view to look at, with nothing to do in it.
The numbers come ready from the host (`src/domain/statistics.ts`).

A day of the year and a week of the graphs can be picked. The line below then says what it held,
which stands in for a tooltip. The graphs by week share the picked week, so they can be compared.

-}

import Browser
import Gtd.Days as Days exposing (DayProgress)
import Gtd.Ui as Ui
import Html exposing (Html, button, div, h3, p, section, span, strong, text)
import Html.Attributes exposing (attribute, class, classList, style)
import Html.Events exposing (onClick)
import Json.Decode as Decode exposing (Decoder)
import Kit.Date as Date
import Kit.Host as Host
import Kit.Ui as Ui
import VirtualDom


port statisticsFromHost : (Decode.Value -> msg) -> Sub msg


type alias Model =
    { statistics : Statistics
    , pickedDay : Maybe String

    -- The Monday of the week picked in one of the graphs by week.
    , pickedWeek : Maybe String
    , error : Maybe String
    }


type alias Statistics =
    { today : String
    , days : List DayProgress
    , totals : Totals
    , weeks : List Week
    , areas : List Area
    , contexts : List ContextCount
    , usage : Usage
    }


type alias Totals =
    { done : Int, activeDays : Int, focusSeconds : Int, projects : Int }


type alias Week =
    { start : String
    , added : Int
    , finished : Int
    , focus : List Int
    , energy : Maybe Float
    , mood : Maybe Float
    , usage : WeekUsage
    }


type alias WeekUsage =
    { seconds : Int, visits : Int }


{-| How much each view was used in the weeks shown, from the usage log.
-}
type alias Usage =
    { logging : Bool, since : Maybe String, views : List ViewCount, unopened : List String }


type alias ViewCount =
    { name : String, seconds : Int, visits : Int, changes : Int }


type alias Area =
    { name : String, rest : Bool }


type alias ContextCount =
    { name : String, done : Int }


type Msg
    = GotHost Decode.Value
    | PickDay String
    | PickWeek String


main : Program Decode.Value Model Msg
main =
    Browser.element
        { init = \flags -> ( init flags, Cmd.none )
        , update = \msg model -> ( update msg model, Cmd.none )
        , subscriptions = \_ -> statisticsFromHost GotHost
        , view = view
        }


init : Decode.Value -> Model
init flags =
    receive (Decode.decodeValue statisticsDecoder flags)
        { statistics = { today = "", days = [], totals = Totals 0 0 0 0, weeks = [], areas = [], contexts = [], usage = Usage True Nothing [] [] }
        , pickedDay = Nothing
        , pickedWeek = Nothing
        , error = Nothing
        }


receive : Result Decode.Error Statistics -> Model -> Model
receive result model =
    case result of
        Ok statistics ->
            { model | statistics = statistics, error = Nothing }

        Err error ->
            { model | error = Just (Decode.errorToString error) }


update : Msg -> Model -> Model
update msg model =
    case msg of
        GotHost value ->
            if Host.isClosing value then
                model

            else
                receive (Decode.decodeValue (Decode.field "statistics" statisticsDecoder) value) model

        PickDay day ->
            { model | pickedDay = toggled day model.pickedDay }

        PickWeek week ->
            { model | pickedWeek = toggled week model.pickedWeek }


toggled : a -> Maybe a -> Maybe a
toggled value current =
    if current == Just value then
        Nothing

    else
        Just value



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "dg-view dg-statistics" ]
        [ div [ class "dg-stat-page" ]
            (case model.error of
                Just error ->
                    [ div [ class "dg-panel dg-error", attribute "role" "alert" ] [ text error ] ]

                Nothing ->
                    [ totalsView model.statistics.totals
                    , yearView model
                    , flowView model
                    , focusView model
                    , contextsView model.statistics.contexts
                    , feelingsView model
                    , viewsView model.statistics.usage
                    , timeView model
                    ]
            )
        ]


graph : String -> List (Html Msg) -> List (Html Msg) -> Html Msg
graph heading explanation content =
    section [ class "dg-stat-section" ]
        (h3 [] [ text heading ] :: p [ class "dg-stat-explanation" ] explanation :: content)


totalsView : Totals -> Html Msg
totalsView totals =
    let
        tile number label =
            div [ class "dg-stat-total" ] [ strong [] [ text number ], span [] [ text (" " ++ label) ] ]

        counted count one many =
            tile (String.fromInt count)
                (if count == 1 then
                    one

                 else
                    many
                )
    in
    div [ class "dg-stat-totals" ]
        [ counted totals.done "Action done in a year" "Actions done in a year"
        , counted totals.activeDays "day with something done" "days with something done"
        , tile (duration totals.focusSeconds) "focused in Sittings"
        , counted totals.projects "Project completed" "Projects completed"
        ]


yearView : Model -> Html Msg
yearView model =
    let
        { days, today } =
            model.statistics

        picked =
            days
                |> List.filter (\day -> day.date == Maybe.withDefault today model.pickedDay)
                |> List.head
    in
    section [ class "dg-stat-section is-wide" ]
        [ h3 [] [ text "Done, day by day" ]
        , p [ class "dg-stat-explanation" ]
            [ text "Actions done and Sittings, "

            -- A narrow pane has no room for the year; the styles show one of the two.
            , span [ class "dg-stat-if-wide" ] [ text "the last year" ]
            , span [ class "dg-stat-if-narrow" ] [ text "the last 20 weeks" ]
            ]
        , div [ class "dg-stat-year" ]
            (Days.weeksOf days
                |> List.map
                    (\week ->
                        div [ class "dg-stat-year-week" ]
                            (Days.monthLabel "dg-stat-month" week :: List.map (dayCell model.pickedDay today) week)
                    )
            )
        , div [ class "dg-stat-foot" ]
            [ p [ class "dg-stat-readout" ] [ text (picked |> Maybe.map (Days.dayText today) |> Maybe.withDefault "") ]
            , span [ class "dg-progress-legend", attribute "aria-hidden" "true" ]
                (text "Less "
                    :: List.map (\level -> span [ class ("dg-progress-cell is-level-" ++ String.fromInt level) ] []) (List.range 0 4)
                    ++ [ text " More" ]
                )
            ]
        ]


dayCell : Maybe String -> String -> DayProgress -> Html Msg
dayCell pickedDay today day =
    let
        picked =
            pickedDay == Just day.date
    in
    button
        [ classList
            [ ( "dg-progress-cell dg-flat-button", True )
            , ( "is-level-" ++ String.fromInt (Days.level day), True )
            , ( "is-today", day.date == today )
            , ( "is-picked", picked )
            ]
        , attribute "aria-pressed" (Ui.boolAttribute picked)
        , onClick (PickDay day.date)
        ]
        [ Ui.srOnly (Days.dayText today day) ]


flowView : Model -> Html Msg
flowView model =
    let
        weeks =
            model.statistics.weeks

        axis =
            axisUpTo (weeks |> List.concatMap (\week -> [ week.added, week.finished ]) |> List.maximum |> Maybe.withDefault 0 |> toFloat)

        said week =
            String.fromInt week.added ++ " added, " ++ String.fromInt week.finished ++ " finished"

        bar name count =
            div [ class ("dg-stat-bar " ++ name), style "height" (percent (toFloat count / axis.top)) ] []
    in
    graph "Added and finished"
        [ text "Actions a week" ]
        [ columnChart model axis String.fromInt said (\week -> [ bar "is-added" week.added, bar "is-finished" week.finished ])
        , weekReadout model said
        , legend [ ( "is-added", "Added" ), ( "is-finished", "Finished" ) ]
        ]


focusView : Model -> Html Msg
focusView model =
    let
        { areas, weeks } =
            model.statistics

        hours seconds =
            toFloat seconds / 3600

        axis =
            axisUpTo (weeks |> List.map (.focus >> List.sum >> hours) |> List.maximum |> Maybe.withDefault 0)

        colours =
            List.indexedMap
                (\index area ->
                    if area.rest then
                        "is-rest"

                    else
                        "is-series-" ++ String.fromInt (index + 1)
                )
                areas

        said week =
            case List.filter (\( _, seconds ) -> seconds > 0) (List.map2 Tuple.pair areas week.focus) of
                [] ->
                    "no Sittings"

                [ ( area, seconds ) ] ->
                    area.name ++ " " ++ duration seconds

                parts ->
                    duration (List.sum week.focus)
                        ++ " ("
                        ++ String.join ", " (List.map (\( area, seconds ) -> area.name ++ " " ++ duration seconds) parts)
                        ++ ")"

        stack week =
            [ div [ class "dg-stat-stack", style "height" (percent (hours (List.sum week.focus) / axis.top)) ]
                (List.map2 Tuple.pair colours week.focus
                    |> List.filter (\( _, seconds ) -> seconds > 0)
                    |> List.map (\( colour, seconds ) -> div [ class colour, style "flex-grow" (String.fromInt seconds) ] [])
                )
            ]
    in
    graph "Focus time by area"
        [ text "Hours in Sittings a week" ]
        (if List.isEmpty areas then
            [ nothingYet "No Sittings in the last 12 weeks." ]

         else
            [ columnChart model axis (\tick -> String.fromInt tick ++ "h") said stack
            , weekReadout model said
            , legend (List.map2 (\colour area -> ( colour, area.name )) colours areas)
            ]
        )


contextsView : List ContextCount -> Html Msg
contextsView contexts =
    let
        most =
            contexts |> List.map .done |> List.maximum |> Maybe.withDefault 1

        row context =
            div [ class "dg-stat-row" ]
                [ span [ class "dg-stat-row-name" ] [ text context.name ]
                , div [ class "dg-stat-row-track" ]
                    [ div [ class "dg-stat-row-bar", style "width" (percent (toFloat context.done / toFloat most * 0.85)) ] []
                    , span [] [ text (String.fromInt context.done) ]
                    ]
                ]
    in
    graph "Where things get done"
        [ text "Actions done in a year, by context" ]
        (if List.isEmpty contexts then
            [ nothingYet "No Actions done in the last year." ]

         else
            List.map row contexts
        )


feelingsView : Model -> Html Msg
feelingsView model =
    let
        weeks =
            model.statistics.weeks

        said week =
            case ( week.energy, week.mood ) of
                ( Just energy, Just mood ) ->
                    "energy " ++ oneDecimal energy ++ ", mood " ++ oneDecimal mood

                _ ->
                    "no check-in"
    in
    graph "Energy and mood"
        [ text "Weekly average of your check-ins, 1 to 5" ]
        (if List.all (\week -> week.energy == Nothing) weeks then
            [ nothingYet "No check-ins in the last 12 weeks. “Tell me more” in What to do next? asks for one." ]

         else
            [ lineChart model "Energy" .energy said
            , lineChart model "Mood" .mood said
            , weekReadout model said
            ]
        )


viewsView : Usage -> Html Msg
viewsView usage =
    let
        most =
            usage.views |> List.map .seconds |> List.maximum |> Maybe.withDefault 0 |> max 1

        -- What a screen reader hears after a number, since the heading is a row of its own.
        cell number said =
            span [ class "dg-stat-number" ] [ text number, Ui.srOnly (" " ++ said) ]

        row view_ =
            div [ class "dg-stat-row is-view" ]
                [ span [ class "dg-stat-row-name" ] [ text view_.name ]
                , div [ class "dg-stat-row-track" ]
                    [ div [ class "dg-stat-row-bar", style "width" (percent (toFloat view_.seconds / toFloat most)) ] [] ]
                , cell (duration view_.seconds) "open"
                , cell (String.fromInt view_.visits) "visits"
                , cell
                    (if view_.changes == 0 then
                        "–"

                     else
                        String.fromInt view_.changes
                    )
                    "changes"
                ]
    in
    graph "Which views you use"
        [ text (usagePeriod usage ++ ", with the changes made from each") ]
        (if List.isEmpty usage.views then
            [ nothingYet (nothingLogged usage) ]

         else
            div [ class "dg-stat-row is-view is-heading", attribute "aria-hidden" "true" ]
                [ span [] []
                , span [] []
                , span [ class "dg-stat-number" ] [ text "Time" ]
                , span [ class "dg-stat-number" ] [ text "Visits" ]
                , span [ class "dg-stat-number" ] [ text "Changes" ]
                ]
                :: List.map row usage.views
                ++ (if List.isEmpty usage.unopened then
                        []

                    else
                        [ p [ class "dg-stat-unopened" ] [ text ("Not opened: " ++ String.join ", " usage.unopened) ] ]
                   )
        )


timeView : Model -> Html Msg
timeView model =
    let
        { usage, weeks } =
            model.statistics

        hours week =
            toFloat week.usage.seconds / 3600

        axis =
            axisUpTo (weeks |> List.map hours |> List.maximum |> Maybe.withDefault 0)

        said week =
            case week.usage.visits of
                0 ->
                    "no visits"

                1 ->
                    duration week.usage.seconds ++ " in 1 visit"

                visits ->
                    duration week.usage.seconds ++ " in " ++ String.fromInt visits ++ " visits"

        bar week =
            [ div [ class "dg-stat-stack", style "height" (percent (hours week / axis.top)) ]
                [ div [ class "is-series-1", style "flex-grow" "1" ] [] ]
            ]
    in
    graph "Time in Dragonglass"
        [ text "Hours in its views a week, on all your devices" ]
        (if List.isEmpty usage.views then
            [ nothingYet (nothingLogged usage) ]

         else
            [ columnChart model axis (\tick -> String.fromInt tick ++ "h") said bar
            , weekReadout model said
            ]
        )


usagePeriod : Usage -> String
usagePeriod usage =
    case usage.since of
        Just day ->
            "Since " ++ Date.display day

        Nothing ->
            "The last 12 weeks"


nothingLogged : Usage -> String
nothingLogged usage =
    if usage.logging then
        "No visits in the last 12 weeks."

    else
        "The usage log is switched off. Settings → Usage log switches it on."


nothingYet : String -> Html Msg
nothingYet message =
    p [ class "dg-stat-nothing" ] [ text message ]



-- GRAPHS BY WEEK


type alias Axis =
    { top : Float, ticks : List Int }


{-| An axis from 0 with two to five round steps, tall enough for `highest`.
-}
axisUpTo : Float -> Axis
axisUpTo highest =
    let
        stepFrom size =
            [ size, 2 * size, 5 * size ]
                |> List.filter (\step -> highest <= toFloat (4 * step))
                |> List.head
                |> Maybe.withDefault 0
                |> (\step ->
                        if step > 0 then
                            step

                        else
                            stepFrom (10 * size)
                   )

        step_ =
            stepFrom 1

        count =
            max 1 (ceiling (highest / toFloat step_))
    in
    { top = toFloat (count * step_), ticks = List.map ((*) step_) (List.range 0 count) }


{-| Columns for each week, standing on the axis. Every week is one button, as tall as the graph.
-}
columnChart : Model -> Axis -> (Int -> String) -> (Week -> String) -> (Week -> List (Html Msg)) -> Html Msg
columnChart model axis tickLabel said columns =
    div [ class "dg-stat-chart" ]
        [ div [ class "dg-stat-plot" ]
            (List.map (\tick -> gridLine (toFloat tick / axis.top) (tickLabel tick)) axis.ticks
                ++ [ weekButtons model said columns ]
            )
        , weekLabels model.statistics.weeks
        ]


{-| One measure from 1 to 5 as a line, its latest value beside it. The line stops at a week without a
check-in instead of guessing it.
-}
lineChart : Model -> String -> (Week -> Maybe Float) -> (Week -> String) -> Html Msg
lineChart model name measure said =
    let
        weeks =
            model.statistics.weeks

        count =
            toFloat (List.length weeks)

        height value =
            (value - 1) / 4

        points =
            List.indexedMap (\index week -> Maybe.map (Tuple.pair ((toFloat index + 0.5) / count)) (measure week)) weeks

        latest =
            points |> List.filterMap identity |> List.reverse |> List.head

        dot className ( x, value ) =
            div [ class className, style "left" (percent x), style "bottom" (percent (height value)) ] []

        line run =
            case run of
                [ point ] ->
                    -- A lone week has no neighbour to draw a line to.
                    if Just point == latest then
                        Nothing

                    else
                        Just (dot "dg-stat-dot is-lone" point)

                _ ->
                    Just (polyline (List.map (\( x, value ) -> ( x, 1 - height value )) run))
    in
    div [ class "dg-stat-line" ]
        [ span [ class "dg-stat-line-name" ] [ text name ]
        , div [ class "dg-stat-plot" ]
            (List.map (\tick -> gridLine (height (toFloat tick)) (String.fromInt tick)) [ 1, 3, 5 ]
                ++ List.filterMap line (runs points)
                ++ [ latest |> Maybe.map (dot "dg-stat-dot") |> Maybe.withDefault (text "")
                   , weekButtons model said (\_ -> [])
                   ]
            )
        , strong [ class "dg-stat-line-latest" ] [ text (latest |> Maybe.map (Tuple.second >> oneDecimal) |> Maybe.withDefault "") ]
        ]


{-| The stretches of values without a gap.
-}
runs : List (Maybe a) -> List (List a)
runs values =
    List.foldr
        (\value ( current, done ) ->
            case value of
                Just present ->
                    ( present :: current, done )

                Nothing ->
                    ( [], current :: done )
        )
        ( [], [] )
        values
        |> (\( current, done ) -> current :: done)
        |> List.filter (not << List.isEmpty)


{-| A line through points given as fractions of the plot, from its top left. The drawing stretches
with the plot; the line's width doesn't.
-}
polyline : List ( Float, Float ) -> Html msg
polyline points =
    svg "svg"
        [ attribute "class" "dg-stat-polyline"
        , attribute "viewBox" "0 0 100 100"
        , attribute "preserveAspectRatio" "none"
        , attribute "aria-hidden" "true"
        ]
        [ svg "polyline"
            [ attribute "vector-effect" "non-scaling-stroke"
            , attribute "points"
                (points
                    |> List.map (\( x, y ) -> String.fromFloat (x * 100) ++ "," ++ String.fromFloat (y * 100))
                    |> String.join " "
                )
            ]
            []
        ]


svg : String -> List (Html.Attribute msg) -> List (Html msg) -> Html msg
svg =
    VirtualDom.nodeNS "http://www.w3.org/2000/svg"


gridLine : Float -> String -> Html msg
gridLine height label =
    div [ class "dg-stat-grid-line", style "bottom" (percent height), attribute "aria-hidden" "true" ] [ span [] [ text label ] ]


weekButtons : Model -> (Week -> String) -> (Week -> List (Html Msg)) -> Html Msg
weekButtons model said content =
    div [ class "dg-stat-weeks" ]
        (List.map
            (\week ->
                let
                    picked =
                        model.pickedWeek == Just week.start
                in
                button
                    [ classList [ ( "dg-stat-week", True ), ( "is-picked", picked ) ]
                    , Ui.flat
                    , attribute "aria-pressed" (Ui.boolAttribute picked)
                    , onClick (PickWeek week.start)
                    ]
                    (Ui.srOnly (weekText model.statistics said week) :: content week)
            )
            model.statistics.weeks
        )


{-| The Mondays, every second one for room, so that this week has its own.
-}
weekLabels : List Week -> Html msg
weekLabels weeks =
    let
        isLabelled index =
            modBy 2 (List.length weeks - 1 - index) == 0
    in
    div [ class "dg-stat-week-labels", attribute "aria-hidden" "true" ]
        (List.indexedMap
            (\index week ->
                span []
                    [ text
                        (if isLabelled index then
                            dayAndMonth week.start

                         else
                            ""
                        )
                    ]
            )
            weeks
        )


{-| What the picked week held, or this week.
-}
weekReadout : Model -> (Week -> String) -> Html msg
weekReadout model said =
    let
        weeks =
            model.statistics.weeks

        picked =
            List.filter (\week -> model.pickedWeek == Just week.start) weeks

        shown =
            List.head (picked ++ List.reverse weeks)
    in
    p [ class "dg-stat-readout" ] [ text (shown |> Maybe.map (weekText model.statistics said) |> Maybe.withDefault "") ]


weekText : Statistics -> (Week -> String) -> Week -> String
weekText statistics said week =
    let
        isThisWeek =
            (List.reverse statistics.weeks |> List.head |> Maybe.map .start) == Just week.start
    in
    (if isThisWeek then
        "This week"

     else
        "Week of " ++ Date.display week.start
    )
        ++ ": "
        ++ said week


legend : List ( String, String ) -> Html msg
legend entries =
    div [ class "dg-stat-legend", attribute "aria-hidden" "true" ]
        (List.map (\( colour, name ) -> span [] [ span [ class ("dg-stat-swatch " ++ colour) ] [], text name ]) entries)



-- NUMBERS


percent : Float -> String
percent fraction =
    String.fromFloat (fraction * 100) ++ "%"


oneDecimal : Float -> String
oneDecimal value =
    let
        tenths =
            round (value * 10)
    in
    String.fromInt (tenths // 10) ++ "." ++ String.fromInt (modBy 10 tenths)


{-| Time focused: minutes below an hour, tenths of an hour below ten, then whole hours.
-}
duration : Int -> String
duration seconds =
    if seconds > 0 && seconds < 30 then
        "<1 min"

    else if seconds < 3570 then
        String.fromInt (round (toFloat seconds / 60)) ++ " min"

    else if seconds < 35820 then
        oneDecimal (toFloat seconds / 3600) ++ " h"

    else
        String.fromInt (round (toFloat seconds / 3600)) ++ " h"


{-| `2026-10-05` as `5.10.`, for the short labels below a graph.
-}
dayAndMonth : String -> String
dayAndMonth date =
    let
        number from to =
            String.slice from to date |> String.toInt |> Maybe.map String.fromInt |> Maybe.withDefault ""
    in
    number 8 10 ++ "." ++ number 5 7 ++ "."



-- DECODERS


statisticsDecoder : Decoder Statistics
statisticsDecoder =
    Decode.map7 Statistics
        (Decode.field "today" Decode.string)
        (Decode.field "days" (Decode.list Days.dayDecoder))
        (Decode.field "totals"
            (Decode.map4 Totals
                (Decode.field "done" Decode.int)
                (Decode.field "activeDays" Decode.int)
                (Decode.field "focusSeconds" (Decode.map round Decode.float))
                (Decode.field "projects" Decode.int)
            )
        )
        (Decode.field "weeks" (Decode.list weekDecoder))
        (Decode.field "areas"
            (Decode.list (Decode.map2 Area (Decode.field "name" Decode.string) (Decode.field "rest" Decode.bool)))
        )
        (Decode.field "contexts"
            (Decode.list (Decode.map2 ContextCount (Decode.field "name" Decode.string) (Decode.field "done" Decode.int)))
        )
        (Decode.field "usage"
            (Decode.map4 Usage
                (Decode.field "logging" Decode.bool)
                (Decode.field "since" (Decode.nullable Decode.string))
                (Decode.field "views" (Decode.list viewCountDecoder))
                (Decode.field "unopened" (Decode.list Decode.string))
            )
        )


viewCountDecoder : Decoder ViewCount
viewCountDecoder =
    Decode.map4 ViewCount
        (Decode.field "name" Decode.string)
        (Decode.field "seconds" (Decode.map round Decode.float))
        (Decode.field "visits" Decode.int)
        (Decode.field "changes" Decode.int)


weekDecoder : Decoder Week
weekDecoder =
    Decode.map7 Week
        (Decode.field "start" Decode.string)
        (Decode.field "added" Decode.int)
        (Decode.field "finished" Decode.int)
        (Decode.field "focus" (Decode.list (Decode.map round Decode.float)))
        (Decode.field "energy" (Decode.nullable Decode.float))
        (Decode.field "mood" (Decode.nullable Decode.float))
        (Decode.field "usage"
            (Decode.map2 WeekUsage (Decode.field "seconds" (Decode.map round Decode.float)) (Decode.field "visits" Decode.int))
        )
