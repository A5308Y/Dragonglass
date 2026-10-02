port module TimelineView exposing (main)

{-| One day: the evening before, the night's sleep stages and heart rate, and
the day's tags. Drag across the chart to tag a span.

The host sends the month files, tags and time zone for the day; this program
does the rest and asks the host to navigate or open the tag dialog.

-}

import Browser
import Browser.Events
import Dict
import Html exposing (Html, button, div, h4, span, text)
import Html.Attributes exposing (attribute, class, style, title)
import Html.Events exposing (on, onClick)
import Json.Decode as D
import Json.Encode as E
import Oura.Day as Day exposing (Day)
import Oura.Report exposing (fixed)
import Oura.Store as Store exposing (Collection(..))
import Oura.Summary as Summary exposing (NightMetrics)
import Oura.Tags as Tags exposing (Tag)
import Oura.Timeline as Timeline exposing (HourRow, Interval, Placed, Point, Stage(..), StageSegment)
import Oura.Zone as Zone exposing (Zone)
import Svg exposing (Svg)
import Svg.Attributes as SA


port timelineOut : E.Value -> Cmd msg


port timelineIn : (D.Value -> msg) -> Sub msg


main : Program D.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , view = view
        , subscriptions = subscriptions
        }



-- MODEL


type alias Loaded =
    { day : Day
    , zone : Zone
    , window : Interval
    , points : List Point
    , segments : List StageSegment
    , placed : List Placed
    , allDay : List Tag
    , night : NightMetrics
    , rows : List HourRow
    }


type alias Model =
    { width : Int
    , loaded : Maybe Loaded
    , problem : Maybe String

    -- Pointer position over the plot, in px from its left edge.
    , hover : Maybe Float
    , drag : Maybe { from : Float, to : Float }
    }


type Msg
    = FromHost D.Value
    | Hover Float
    | Leave
    | DragStart Float
    | DragEnd
    | Navigate Day
    | Today
    | AddTag
    | EditTag Tag


init : D.Value -> ( Model, Cmd Msg )
init flags =
    ( { width = D.decodeValue (D.field "width" D.int) flags |> Result.withDefault 600
      , loaded = Nothing
      , problem = Nothing
      , hover = Nothing
      , drag = Nothing
      }
    , Cmd.none
    )


subscriptions : Model -> Sub Msg
subscriptions model =
    Sub.batch
        [ timelineIn FromHost

        -- The button may be released outside the chart.
        , if model.drag /= Nothing then
            Browser.Events.onMouseUp (D.succeed DragEnd)

          else
            Sub.none
        ]



-- UPDATE


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        FromHost value ->
            case D.decodeValue hostDecoder value of
                Ok (Width w) ->
                    ( { model | width = w }, Cmd.none )

                Ok (Data result) ->
                    case result of
                        Ok loaded ->
                            -- The previous day stays on screen until the new one is here.
                            ( { model | loaded = Just loaded, problem = Nothing, hover = Nothing, drag = Nothing }, Cmd.none )

                        Err problem ->
                            ( { model | problem = Just problem }, Cmd.none )

                Err err ->
                    ( { model | problem = Just (D.errorToString err) }, Cmd.none )

        Hover px ->
            ( { model | hover = Just px, drag = Maybe.map (\d -> { d | to = px }) model.drag }, Cmd.none )

        Leave ->
            ( { model | hover = Nothing }, Cmd.none )

        DragStart px ->
            ( { model | drag = Just { from = px, to = px } }, Cmd.none )

        DragEnd ->
            case ( model.drag, model.loaded ) of
                ( Just drag, Just loaded ) ->
                    let
                        layout =
                            layoutFor model loaded

                        from =
                            layout.timeAt drag.from

                        to =
                            layout.timeAt drag.to

                        -- A click without a real drag tags a moment.
                        draft =
                            if abs (to - from) < 10 * 60000 then
                                Timeline.selectionToDraft loaded.zone from from

                            else
                                Timeline.selectionToDraft loaded.zone from to
                    in
                    ( { model | drag = Nothing }
                    , send "tag" (E.object [ ( "day", Day.encode draft.day ), ( "time", E.string draft.time ) ])
                    )

                _ ->
                    ( { model | drag = Nothing }, Cmd.none )

        Navigate day ->
            ( model, send "navigate" (Day.encode day) )

        Today ->
            ( model, send "today" E.null )

        AddTag ->
            case model.loaded of
                Just loaded ->
                    ( model, send "add" (Day.encode loaded.day) )

                Nothing ->
                    ( model, Cmd.none )

        EditTag tag ->
            ( model, send "edit" (E.string tag.id) )


send : String -> E.Value -> Cmd Msg
send kind value =
    timelineOut (E.object [ ( kind, value ) ])


type FromHost
    = Width Int
    | Data (Result String Loaded)


hostDecoder : D.Decoder FromHost
hostDecoder =
    D.oneOf
        [ D.field "width" D.int |> D.map Width
        , D.field "data" dataDecoder |> D.map Data
        ]


dataDecoder : D.Decoder (Result String Loaded)
dataDecoder =
    D.map4 load
        (D.field "day" Day.decoder)
        (D.field "zone" Zone.decoder)
        (D.field "months" (D.keyValuePairs D.string))
        (D.field "tags" (D.list Tags.decoder))


load : Day -> Zone -> List ( String, String ) -> List Tag -> Result String Loaded
load day zone months tags =
    months
        |> List.foldr
            (\( name, text ) acc ->
                case Day.monthFromString name of
                    Just month ->
                        Result.map2 (::) (Store.parse month text) acc

                    Nothing ->
                        Err ("Not a month: " ++ name)
            )
            (Ok [])
        |> Result.map
            (\files ->
                let
                    window =
                        Timeline.dayWindow zone day

                    points =
                        Timeline.heartRate window (List.concatMap (Store.records HeartRate) files)

                    segments =
                        List.concatMap (Store.records Sleep) files
                            |> Timeline.sleepsIn window
                            |> List.concatMap Timeline.hypnogram

                    placed =
                        Timeline.placeTags zone window tags
                in
                { day = day
                , zone = zone
                , window = window
                , points = points
                , segments = segments
                , placed = placed
                , allDay = Tags.onDay day tags |> List.filter (\t -> t.span.start == Nothing)
                , night =
                    Summary.index files
                        |> Dict.get (Day.toInt day)
                        |> Maybe.withDefault Summary.emptyDay
                        |> Summary.nightMetrics
                , rows = Timeline.hourRows window points segments placed
                }
            )



-- LAYOUT


type alias Layout =
    { width : Float
    , plotLeft : Float
    , plotWidth : Float
    , lanes : Int
    , stagesTop : Float
    , hrTop : Float
    , axisTop : Float
    , height : Float
    , x : Int -> Float
    , timeAt : Float -> Int
    }


left : Float
left =
    52


right : Float
right =
    12


laneHeight : Float
laneHeight =
    22


gap : Float
gap =
    14


stageRow : Float
stageRow =
    14


hrHeight : Float
hrHeight =
    120


layoutFor : Model -> Loaded -> Layout
layoutFor model loaded =
    let
        width =
            toFloat (max model.width 320)

        plotWidth =
            width - left - right

        lanes =
            loaded.placed |> List.map (\p -> p.lane + 1) |> List.maximum |> Maybe.withDefault 1

        stagesTop =
            toFloat lanes * laneHeight + gap

        hrTop =
            stagesTop + toFloat (List.length Timeline.stages) * stageRow + gap

        axisTop =
            hrTop + hrHeight

        span =
            toFloat (loaded.window.end - loaded.window.start)
    in
    { width = width
    , plotLeft = left
    , plotWidth = plotWidth
    , lanes = lanes
    , stagesTop = stagesTop
    , hrTop = hrTop
    , axisTop = axisTop
    , height = axisTop + 22
    , x = \t -> left + toFloat (t - loaded.window.start) / span * plotWidth
    , timeAt = \px -> loaded.window.start + round (clamp 0 plotWidth px / plotWidth * span)
    }



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "oura-timeline" ]
        (case model.loaded of
            Just loaded ->
                [ header loaded
                , problemLine model
                , tiles loaded.night
                , allDay loaded
                , chart model loaded
                , div [ class "oura-chart-hint" ] [ text "Drag across the chart to tag a span, click to tag a moment, click a tag to edit it." ]
                , table loaded
                ]

            Nothing ->
                [ problemLine model ]
        )


problemLine : Model -> Html Msg
problemLine model =
    case model.problem of
        Just p ->
            div [ class "oura-problem" ] [ text p ]

        Nothing ->
            text ""


header : Loaded -> Html Msg
header loaded =
    div [ class "oura-timeline-header" ]
        [ button [ class "clickable-icon", attribute "aria-label" "Previous day", onClick (Navigate (Day.add -1 loaded.day)) ] [ text "‹" ]
        , h4 [] [ text (longDate loaded.day) ]
        , button [ class "clickable-icon", attribute "aria-label" "Next day", onClick (Navigate (Day.add 1 loaded.day)) ] [ text "›" ]
        , div [ class "oura-spacer" ] []
        , button [ onClick Today ] [ text "Today" ]
        , button [ class "mod-cta", onClick AddTag ] [ text "Add tag" ]
        ]


longDate : Day -> String
longDate day =
    let
        p =
            Day.toParts day
    in
    Zone.weekdayName day ++ ", " ++ String.fromInt p.day ++ " " ++ Zone.monthName p.month ++ " " ++ String.fromInt p.year


tiles : NightMetrics -> Html Msg
tiles n =
    let
        tile label value unit =
            div [ class "oura-tile" ]
                [ div [ class "oura-tile-label" ] [ text label ]
                , div [ class "oura-tile-value" ]
                    [ text (Maybe.map (\v -> String.fromInt v ++ unit) value |> Maybe.withDefault "–") ]
                ]
    in
    div [ class "oura-tiles" ]
        [ tile "Sleep score" n.sleepScore ""
        , tile "Readiness" n.readiness ""
        , tile "HRV" n.hrv " ms"
        , tile "Lowest HR" n.lowestHr " bpm"
        , tile "Total sleep" n.totalSleep " min"
        , tile "Deep sleep" n.deepSleep " min"
        , div [ class "oura-tiles-note" ] [ text "Night before this day" ]
        ]


allDay : Loaded -> Html Msg
allDay loaded =
    if List.isEmpty loaded.allDay then
        text ""

    else
        div [ class "oura-allday" ]
            (span [ class "oura-allday-label" ] [ text "All day" ]
                :: List.map (\t -> button [ class "oura-chip", onClick (EditTag t) ] [ text t.tagType ]) loaded.allDay
            )


chart : Model -> Loaded -> Html Msg
chart model loaded =
    let
        layout =
            layoutFor model loaded
    in
    div [ class "oura-chart", style "height" (pixels layout.height) ]
        ([ Svg.svg
            [ SA.width (String.fromFloat layout.width)
            , SA.height (String.fromFloat layout.height)
            , SA.class "oura-svg"
            , attribute "role" "img"
            , attribute "aria-label" ("Sleep stages, heart rate and tags for " ++ Day.toString loaded.day)
            ]
            (grid layout loaded
                ++ trackLabels layout
                ++ stageMarks layout loaded
                ++ heartRateMarks layout loaded
                ++ pointerMarks model layout
            )
         , overlay layout
         ]
            ++ List.map (tagMark layout) loaded.placed
            ++ [ tooltip model layout loaded ]
        )


pixels : Float -> String
pixels v =
    String.fromFloat v ++ "px"


grid : Layout -> Loaded -> List (Svg Msg)
grid layout loaded =
    let
        ticks =
            Timeline.hourTicks loaded.zone loaded.window 3
    in
    List.concatMap
        (\( t, label ) ->
            [ Svg.line
                [ SA.x1 (String.fromFloat (layout.x t))
                , SA.x2 (String.fromFloat (layout.x t))
                , SA.y1 "0"
                , SA.y2 (String.fromFloat layout.axisTop)
                , SA.class
                    (if label == "00:00" then
                        "oura-grid oura-grid-midnight"

                     else
                        "oura-grid"
                    )
                ]
                []
            , Svg.text_
                [ SA.x (String.fromFloat (layout.x t)), SA.y (String.fromFloat (layout.axisTop + 15)), SA.class "oura-axis-label", SA.textAnchor "middle" ]
                [ Svg.text label ]
            ]
        )
        ticks
        ++ [ Svg.line
                [ SA.x1 (String.fromFloat layout.plotLeft)
                , SA.x2 (String.fromFloat (layout.plotLeft + layout.plotWidth))
                , SA.y1 (String.fromFloat layout.axisTop)
                , SA.y2 (String.fromFloat layout.axisTop)
                , SA.class "oura-baseline"
                ]
                []
           ]


trackLabels : Layout -> List (Svg Msg)
trackLabels layout =
    let
        label y t =
            Svg.text_ [ SA.x "0", SA.y (String.fromFloat y), SA.class "oura-track-label" ] [ Svg.text t ]
    in
    label 15 "Tags"
        :: List.indexedMap (\i stage -> label (layout.stagesTop + toFloat i * stageRow + 11) (Timeline.stageLabel stage)) Timeline.stages
        ++ [ label (layout.hrTop + 11) "HR" ]


stageRowIndex : Stage -> Int
stageRowIndex stage =
    case stage of
        Awake ->
            0

        Rem ->
            1

        Light ->
            2

        Deep ->
            3


stageClass : Stage -> String
stageClass stage =
    "oura-stage oura-stage-" ++ String.toLower (Timeline.stageLabel stage)


stageMarks : Layout -> Loaded -> List (Svg Msg)
stageMarks layout loaded =
    if List.isEmpty loaded.segments then
        [ Svg.text_ [ SA.x (String.fromFloat (layout.plotLeft + 4)), SA.y (String.fromFloat (layout.stagesTop + 30)), SA.class "oura-empty" ]
            [ Svg.text "No sleep data for this night" ]
        ]

    else
        loaded.segments
            |> List.filterMap
                (\seg ->
                    let
                        x1 =
                            max (layout.x seg.start) layout.plotLeft

                        x2 =
                            min (layout.x seg.end) (layout.plotLeft + layout.plotWidth)
                    in
                    if x2 <= x1 then
                        Nothing

                    else
                        Just
                            (Svg.rect
                                [ SA.x (String.fromFloat x1)
                                , SA.y (String.fromFloat (layout.stagesTop + toFloat (stageRowIndex seg.stage) * stageRow + 1))
                                , SA.width (String.fromFloat (max (x2 - x1) 1))
                                , SA.height (String.fromFloat (stageRow - 2))
                                , SA.rx "2"
                                , SA.class (stageClass seg.stage)
                                ]
                                []
                            )
                )


heartRateMarks : Layout -> Loaded -> List (Svg Msg)
heartRateMarks layout loaded =
    let
        scale =
            Timeline.bpmScale loaded.points

        y bpm =
            layout.hrTop + hrHeight - (bpm - toFloat scale.min) / toFloat (scale.max - scale.min) * hrHeight

        axis =
            List.concatMap
                (\tick ->
                    [ Svg.line
                        [ SA.x1 (String.fromFloat layout.plotLeft)
                        , SA.x2 (String.fromFloat (layout.plotLeft + layout.plotWidth))
                        , SA.y1 (String.fromFloat (y (toFloat tick)))
                        , SA.y2 (String.fromFloat (y (toFloat tick)))
                        , SA.class "oura-grid"
                        ]
                        []
                    , Svg.text_
                        [ SA.x (String.fromFloat (layout.plotLeft - 6)), SA.y (String.fromFloat (y (toFloat tick) + 4)), SA.class "oura-axis-label", SA.textAnchor "end" ]
                        [ Svg.text (String.fromInt tick) ]
                    ]
                )
                scale.ticks

        line run =
            case run of
                [ single ] ->
                    Svg.circle [ SA.cx (String.fromFloat (layout.x single.time)), SA.cy (String.fromFloat (y single.bpm)), SA.r "1.5", SA.class "oura-hr-dot" ] []

                _ ->
                    Svg.path
                        [ SA.d (curve (List.map (\p -> ( layout.x p.time, y p.bpm )) run))
                        , SA.class "oura-hr-line"
                        ]
                        []
    in
    axis
        ++ (if List.isEmpty loaded.points then
                [ Svg.text_ [ SA.x (String.fromFloat (layout.plotLeft + 4)), SA.y (String.fromFloat (layout.hrTop + hrHeight / 2)), SA.class "oura-empty" ]
                    [ Svg.text "No heart-rate data" ]
                ]

            else
                List.map line (Timeline.smooth 15 loaded.points)
           )


{-| A smooth path through the points: Catmull-Rom segments as cubic Béziers.
Control points are clamped to the segment's vertical range, so the curve
doesn't overshoot the data.
-}
curve : List ( Float, Float ) -> String
curve points =
    let
        coord ( px, py ) =
            fixed 1 px ++ "," ++ fixed 1 py

        segment p0 ( x1, y1 ) ( x2, y2 ) p3 =
            let
                ( x0, y0 ) =
                    Maybe.withDefault ( x1, y1 ) p0

                ( x3, y3 ) =
                    Maybe.withDefault ( x2, y2 ) p3

                within v =
                    clamp (min y1 y2) (max y1 y2) v
            in
            " C"
                ++ coord ( x1 + (x2 - x0) / 6, within (y1 + (y2 - y0) / 6) )
                ++ " "
                ++ coord ( x2 - (x3 - x1) / 6, within (y2 - (y3 - y1) / 6) )
                ++ " "
                ++ coord ( x2, y2 )

        go prev list =
            case list of
                a :: b :: rest ->
                    segment prev a b (List.head rest) ++ go (Just a) (b :: rest)

                _ ->
                    ""
    in
    case points of
        first :: _ ->
            "M" ++ coord first ++ go Nothing points

        [] ->
            ""


pointerMarks : Model -> Layout -> List (Svg Msg)
pointerMarks model layout =
    let
        crosshair =
            case model.hover of
                Just h ->
                    [ Svg.line
                        [ SA.x1 (String.fromFloat (layout.plotLeft + h))
                        , SA.x2 (String.fromFloat (layout.plotLeft + h))
                        , SA.y1 "0"
                        , SA.y2 (String.fromFloat layout.axisTop)
                        , SA.class "oura-crosshair"
                        ]
                        []
                    ]

                Nothing ->
                    []

        selection =
            case model.drag of
                Just d ->
                    [ Svg.rect
                        [ SA.x (String.fromFloat (layout.plotLeft + min d.from d.to))
                        , SA.y "0"
                        , SA.width (String.fromFloat (abs (d.to - d.from)))
                        , SA.height (String.fromFloat layout.axisTop)
                        , SA.class "oura-selection"
                        ]
                        []
                    ]

                Nothing ->
                    []
    in
    selection ++ crosshair


{-| Takes the pointer over the plot; tag marks sit above it so they stay clickable.
-}
overlay : Layout -> Html Msg
overlay layout =
    let
        offsetX =
            D.field "offsetX" D.float
    in
    div
        [ class "oura-hit"
        , style "left" (pixels layout.plotLeft)
        , style "width" (pixels layout.plotWidth)
        , style "height" (pixels layout.axisTop)
        , on "pointerdown" (D.map DragStart offsetX)
        , on "pointermove" (D.map Hover offsetX)
        , on "pointerleave" (D.succeed Leave)
        ]
        []


tagMark : Layout -> Placed -> Html Msg
tagMark layout placed =
    let
        top =
            toFloat placed.lane * laneHeight + 3

        h =
            laneHeight - 6

        x1 =
            max (layout.x placed.start) layout.plotLeft

        labelWidth =
            toFloat (String.length placed.tag.tagType) * 6.5 + 8

        description =
            placed.tag.tagType
                ++ ", "
                ++ Tags.formatSpan placed.tag.span
                ++ (if placed.tag.note == "" then
                        ""

                    else
                        " · " ++ placed.tag.note
                   )

        limit =
            layout.plotLeft + layout.plotWidth + right

        label lx inside =
            if lx + labelWidth <= limit then
                [ span
                    [ class
                        (if inside then
                            "oura-tag-label oura-tag-label-inside"

                         else
                            "oura-tag-label"
                        )
                    , style "left" (pixels (lx - x1))
                    ]
                    [ text placed.tag.tagType ]
                ]

            else
                []

        ( mark, labels ) =
            case placed.end of
                Nothing ->
                    ( div [ class "oura-tag-mark oura-tag-point", style "left" "-5px", style "top" (pixels (h / 2 - 5)) ] []
                    , label (x1 + 9) False
                    )

                Just end ->
                    let
                        x2 =
                            min (layout.x end) (layout.plotLeft + layout.plotWidth)

                        w =
                            max (x2 - x1) 2

                        -- Inside the bar if it fits with padding, otherwise just after it.
                        inside =
                            w >= labelWidth
                    in
                    ( div [ class "oura-tag-mark", style "width" (pixels w), style "height" (pixels h) ] []
                    , if inside then
                        label (x1 + 4) True

                      else
                        label (x2 + 4) False
                    )
    in
    button
        [ class "oura-tag"
        , style "left" (pixels x1)
        , style "top" (pixels top)
        , style "height" (pixels h)
        , title description
        , attribute "aria-label" description
        , onClick (EditTag placed.tag)
        ]
        (mark :: labels)


tooltip : Model -> Layout -> Loaded -> Html Msg
tooltip model layout loaded =
    case model.hover of
        Nothing ->
            text ""

        Just h ->
            let
                time =
                    layout.timeAt h

                local =
                    Zone.toLocal loaded.zone time

                clock =
                    Tags.clockToString (Tags.clockFromMinutes local.minutes)

                boxLeft =
                    if layout.plotLeft + h + 14 + 180 > layout.width then
                        layout.plotLeft + h - 14 - 180

                    else
                        layout.plotLeft + h + 14

                row key value label =
                    div [ class "oura-tooltip-row" ]
                        [ span [ class ("oura-key " ++ key) ] []
                        , span [ class "oura-tooltip-value" ] [ text value ]
                        , span [ class "oura-tooltip-label" ] [ text label ]
                        ]

                content =
                    case model.drag of
                        Just d ->
                            let
                                draft =
                                    Timeline.selectionToDraft loaded.zone (layout.timeAt d.from) (layout.timeAt d.to)
                            in
                            [ div [ class "oura-tooltip-value" ] [ text (String.replace "-" "–" draft.time) ]
                            , div [ class "oura-tooltip-label" ] [ text "Release to tag" ]
                            ]

                        Nothing ->
                            div [ class "oura-tooltip-label" ] [ text (Zone.weekdayName local.day ++ " " ++ clock) ]
                                :: row "oura-key-hr"
                                    (Timeline.nearest loaded.points time |> Maybe.map (\p -> String.fromInt p.bpm ++ " bpm") |> Maybe.withDefault "–")
                                    "Heart rate"
                                :: (loaded.segments
                                        |> List.filter (\s -> s.start <= time && time < s.end)
                                        |> List.map (\s -> row (stageClass s.stage |> String.replace "oura-stage " "oura-key-stage ") (Timeline.stageLabel s.stage) "Sleep stage")
                                   )
                                ++ (loaded.placed
                                        |> List.filter (\p -> p.start <= time && time < Maybe.withDefault (p.start + 15 * 60000) p.end)
                                        |> List.map (\p -> row "oura-key-tag" p.tag.tagType (Tags.formatSpan p.tag.span))
                                   )
            in
            div [ class "oura-tooltip", style "left" (pixels (max boxLeft 0)) ] content


table : Loaded -> Html Msg
table loaded =
    let
        cell s =
            Html.td [] [ text s ]

        maybeInt =
            Maybe.map String.fromInt >> Maybe.withDefault "–"

        hourLabel ms =
            let
                local =
                    Zone.toLocal loaded.zone ms
            in
            Zone.weekdayName local.day ++ " " ++ Tags.clockToString (Tags.clockFromMinutes local.minutes)
    in
    Html.details [ class "oura-table" ]
        [ Html.summary [] [ text "Table" ]
        , Html.table []
            [ Html.thead [] [ Html.tr [] (List.map (\h -> Html.th [] [ text h ]) [ "Hour", "Avg HR", "Min HR", "Max HR", "Sleep", "Tags" ]) ]
            , Html.tbody []
                (List.map
                    (\r ->
                        Html.tr []
                            [ cell (hourLabel r.start)
                            , cell (maybeInt r.avgHr)
                            , cell (maybeInt r.minHr)
                            , cell (maybeInt r.maxHr)
                            , cell (r.stageMinutes |> List.map (\( s, m ) -> Timeline.stageLabel s ++ " " ++ String.fromInt m ++ "m") |> String.join ", ")
                            , cell (String.join ", " r.tagTypes)
                            ]
                    )
                    loaded.rows
                )
            ]
        ]
