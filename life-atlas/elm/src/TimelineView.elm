port module TimelineView exposing (main)

{-| One day: the evening before, the night's sleep stages and heart rate, and
the day's tags. Drag across the chart to tag a span; scroll to pan through
time, across days.

The host sends the month files, tags and time zone for the day; this program
does the rest and asks the host to navigate or open the tag dialog.

-}

import Atlas.Activity as Activity
import Atlas.Calendar as Calendar
import Atlas.Day as Day exposing (Day)
import Atlas.Location as Location exposing (Exposure, Place(..))
import Atlas.Numbers as Numbers
import Atlas.Report exposing (fixed)
import Atlas.Screen as Screen
import Atlas.Store as Store exposing (Collection(..))
import Atlas.Summary as Summary exposing (NightMetrics)
import Atlas.Tags as Tags exposing (Tag)
import Atlas.Timeline as Timeline exposing (Interval, Placed, Point, Stage(..), StageSegment)
import Atlas.Weather as Weather
import Atlas.Zone as Zone exposing (Zone)
import Browser
import Browser.Events
import Calories.Meals as Meals
import Dict
import Html exposing (Html, button, div, h4, input, span, text)
import Html.Attributes exposing (attribute, class, style, title, type_, value)
import Html.Events exposing (on, onClick, preventDefaultOn)
import Json.Decode as D
import Json.Encode as E
import Process
import Svg exposing (Svg)
import Svg.Attributes as SA
import Task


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

    -- The day's own window: 18:00 the evening before until midnight.
    , base : Interval

    -- What the data below covers: the base window and margin either side to pan into.
    , range : Interval
    , points : List Point
    , segments : List StageSegment

    -- Tags of the loaded range; they are put in lanes per render, since how
    -- much room a label needs depends on the zoom.
    , rangeTags : List Tag
    , allDay : List Tag

    -- Days up to today, around the shown one, without any tag yet.
    , untagged : List Day
    , night : NightMetrics
    , location : Maybe LocationView

    -- Oura's 5-minute activity (MET and class), separate from heart rate.
    , activity : List Activity.Slot

    -- This Mac's display-on stretches, and the day's screen minutes.
    , screen : Maybe ScreenView

    -- Meals from the calorie log, when there is one.
    , food : Maybe FoodView

    -- Google Calendar events, when the calendar is turned on.
    , calendar : Maybe CalendarView

    -- What was read from the location log, or why there is nothing.
    , locationStatus : String
    }


type alias FoodView =
    { meals : List TimedMeal
    , stats : Meals.DayStats
    }


{-| A meal with its times in epoch ms. A meal of one entry gets a few minutes,
so it has something to show and to hover.
-}
type alias TimedMeal =
    { start : Int
    , end : Int
    , meal : Meals.Meal
    }


{-| Timed events of the loaded range, put in lanes per render like tags; and
the day's all-day events.
-}
type alias CalendarView =
    { timed : List ( Calendar.Event, Interval )
    , allDay : List Calendar.Event
    }


type alias ScreenView =
    { sessions : List Interval
    , stats : Screen.DayStats
    }


{-| Home vs. outside and daylight, when the location log is set up.
-}
type alias LocationView =
    { spans : List Location.Span

    -- Between sunset and sunrise; empty without home coordinates.
    , nights : List Interval
    , exposure : Maybe Exposure
    , daylightKnown : Bool

    -- Hourly weather over the loaded range; empty before the first weather sync.
    , weather : List Weather.Hour
    }


{-| How far past the day's window the data reaches, so panning has something
to show while the neighbouring day loads.
-}
margin : Int
margin =
    18 * 3600000


type alias Model =
    { width : Int
    , loaded : Maybe Loaded
    , problem : Maybe String

    -- Pointer position over the plot, in px from its left edge.
    , hover : Maybe Float
    , drag : Maybe { from : Float, to : Float }

    -- Start of the visible window after panning (epoch ms); Nothing: the day's own window.
    , viewStart : Maybe Int

    -- How much time the window shows after zooming in (ms); Nothing: the whole day's window.
    , length : Maybe Int

    -- The day panning asked the host for; its data keeps the panned position.
    , pendingDay : Maybe Day

    -- Obsidian mobile: bigger tag targets and touch wording in the hints.
    , touchDevice : Bool

    -- The night and day tiles, or just a line with the main numbers.
    , tilesOpen : Bool

    -- A finger on the plot, and a count that tells a long press's timer
    -- whether it still belongs to the current touch.
    , touch : Maybe Touch
    , touchCount : Int
    }


{-| A finger on the plot. It shows the values at a tap, pans when it moves
sideways, and selects a span to tag after it was held still for a moment;
with a second finger it zooms. Moving up or down scrolls the view instead
(the browser cancels the touch).
-}
type alias Touch =
    { id : Int
    , startX : Float
    , lastX : Float
    , gesture : Gesture
    }


type Gesture
    = Undecided
    | Panning
    | Selecting
    | Pinching Pinch


{-| Two fingers: the time that was under their midpoint stays under it, and
the window's length changes with their distance.
-}
type alias Pinch =
    { otherId : Int
    , otherX : Float
    , startDistance : Float
    , startLength : Int
    , anchor : Int
    }


{-| A pointer event on the plot: which pointer, and where, in px from the plot's left edge.
-}
type alias Pointer =
    { id : Int
    , x : Float
    }


type Msg
    = FromHost D.Value
    | Hover Float
    | Leave
    | DragStart Float
    | DragEnd
    | TouchStart Pointer
    | TouchMove Pointer
    | TouchEnd Pointer
    | TouchCancel
    | LongPress Int
    | NoOp
    | Navigate Day
    | Today
    | AddTag
    | EditTag Tag
    | AddTagFor Day
    | Wheel Float
    | WheelZoom Float
    | ZoomTo (Maybe Int)
    | ToggleTiles


init : D.Value -> ( Model, Cmd Msg )
init flags =
    let
        touchDevice =
            D.decodeValue (D.field "touch" D.bool) flags |> Result.withDefault False
    in
    ( { width = D.decodeValue (D.field "width" D.int) flags |> Result.withDefault 600
      , loaded = Nothing
      , problem = Nothing
      , hover = Nothing
      , drag = Nothing
      , viewStart = Nothing
      , length = Nothing
      , pendingDay = Nothing
      , touchDevice = touchDevice
      , tilesOpen = not touchDevice
      , touch = Nothing
      , touchCount = 0
      }
    , Cmd.none
    )


subscriptions : Model -> Sub Msg
subscriptions model =
    Sub.batch
        [ timelineIn FromHost

        -- The button may be released outside the chart. (A touch ends with its own pointerup.)
        , if model.drag /= Nothing && model.touch == Nothing then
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
                            let
                                -- A refresh of the same day, or the day panning reached,
                                -- keeps the position. Another day starts at its own window,
                                -- or when zoomed in, at the same time of day as before.
                                keep =
                                    Maybe.map .day model.loaded == Just loaded.day || model.pendingDay == Just loaded.day

                                sameTimeOfDay =
                                    case ( model.loaded, model.viewStart, model.length ) of
                                        ( Just old, Just start, Just length ) ->
                                            Just (clamp loaded.range.start (loaded.range.end - length) (loaded.base.start + start - old.base.start))

                                        _ ->
                                            Nothing
                            in
                            -- The previous day stays on screen until the new one is here.
                            ( { model
                                | loaded = Just loaded
                                , problem = Nothing
                                , drag = Nothing
                                , viewStart =
                                    if keep then
                                        model.viewStart

                                    else
                                        sameTimeOfDay
                                , pendingDay =
                                    if model.pendingDay == Just loaded.day then
                                        Nothing

                                    else
                                        model.pendingDay
                              }
                            , Cmd.none
                            )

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
            finishDrag model

        TouchStart p ->
            case ( model.touch, model.loaded ) of
                ( Just t, Just loaded ) ->
                    case t.gesture of
                        Pinching _ ->
                            ( model, Cmd.none )

                        _ ->
                            -- A second finger: zoom around the point between the two.
                            let
                                layout =
                                    layoutFor model loaded
                            in
                            ( { model
                                | touch =
                                    Just
                                        { t
                                            | gesture =
                                                Pinching
                                                    { otherId = p.id
                                                    , otherX = p.x
                                                    , startDistance = max 30 (abs (p.x - t.lastX))
                                                    , startLength = visibleLength model loaded
                                                    , anchor = layout.timeAt ((p.x + t.lastX) / 2)
                                                    }
                                        }
                                , drag = Nothing
                                , hover = Nothing
                              }
                            , Cmd.none
                            )

                _ ->
                    let
                        count =
                            model.touchCount + 1
                    in
                    ( { model | touch = Just { id = p.id, startX = p.x, lastX = p.x, gesture = Undecided }, touchCount = count }
                    , Process.sleep longPress |> Task.perform (\_ -> LongPress count)
                    )

        LongPress count ->
            case model.touch of
                Just t ->
                    if count == model.touchCount && t.gesture == Undecided then
                        ( { model
                            | touch = Just { t | gesture = Selecting }
                            , drag = Just { from = t.startX, to = t.lastX }
                            , hover = Just t.lastX
                          }
                        , Cmd.none
                        )

                    else
                        ( model, Cmd.none )

                Nothing ->
                    ( model, Cmd.none )

        TouchMove p ->
            let
                px =
                    p.x
            in
            case ( model.touch, model.loaded ) of
                ( Just t, Just loaded ) ->
                    case t.gesture of
                        Pinching pinch ->
                            let
                                ( x1, x2 ) =
                                    if p.id == t.id then
                                        ( px, pinch.otherX )

                                    else if p.id == pinch.otherId then
                                        ( t.lastX, px )

                                    else
                                        ( t.lastX, pinch.otherX )

                                length =
                                    round (toFloat pinch.startLength * pinch.startDistance / max 30 (abs (x2 - x1)))

                                ( zoomed, cmd ) =
                                    zoom (Just length) pinch.anchor ((x1 + x2) / 2) model loaded
                            in
                            ( { zoomed | touch = Just { t | lastX = x1, gesture = Pinching { pinch | otherX = x2 } } }, cmd )

                        _ ->
                            if p.id /= t.id then
                                ( model, Cmd.none )

                            else
                                touchMove t px model loaded

                _ ->
                    ( model, Cmd.none )

        TouchEnd p ->
            case model.touch of
                Just t ->
                    case t.gesture of
                        Selecting ->
                            finishDrag { model | touch = Nothing, hover = Nothing }

                        Panning ->
                            ( { model | touch = Nothing }, Cmd.none )

                        Undecided ->
                            -- A tap shows the values there until the next tap or swipe.
                            ( { model | touch = Nothing, hover = Just p.x }, Cmd.none )

                        Pinching _ ->
                            -- The finger left on the screen does nothing until it lifts too.
                            ( { model | touch = Nothing }, Cmd.none )

                Nothing ->
                    ( model, Cmd.none )

        TouchCancel ->
            ( { model | touch = Nothing, drag = Nothing }, Cmd.none )

        NoOp ->
            ( model, Cmd.none )

        Navigate day ->
            ( { model | pendingDay = Nothing }, send "navigate" (Day.encode day) )

        Today ->
            ( { model | pendingDay = Nothing }, send "today" E.null )

        Wheel delta ->
            case model.loaded of
                Just loaded ->
                    pan (delta * panSpeed) model loaded

                Nothing ->
                    ( model, Cmd.none )

        WheelZoom delta ->
            case model.loaded of
                Just loaded ->
                    let
                        layout =
                            layoutFor model loaded

                        -- Around the pointer; a mouse wheel notch is about a factor of 1.6.
                        px =
                            Maybe.withDefault (layout.plotWidth / 2) model.hover

                        length =
                            round (toFloat (visibleLength model loaded) * e ^ (clamp -50 50 delta * 0.01))

                        ( zoomed, cmd ) =
                            zoom (Just length) (layout.timeAt px) px model loaded
                    in
                    ( { zoomed | hover = model.hover }, cmd )

                Nothing ->
                    ( model, Cmd.none )

        ZoomTo length ->
            case model.loaded of
                Just loaded ->
                    let
                        layout =
                            layoutFor model loaded
                    in
                    zoom length (layout.timeAt (layout.plotWidth / 2)) (layout.plotWidth / 2) model loaded

                Nothing ->
                    ( model, Cmd.none )

        ToggleTiles ->
            ( { model | tilesOpen = not model.tilesOpen }, Cmd.none )

        AddTag ->
            case model.loaded of
                Just loaded ->
                    ( model, send "add" (Day.encode loaded.day) )

                Nothing ->
                    ( model, Cmd.none )

        AddTagFor day ->
            ( model, send "add" (Day.encode day) )

        EditTag tag ->
            ( model, send "edit" (E.string tag.id) )


{-| One finger moving: select, pan, or decide which of the two it is.
-}
touchMove : Touch -> Float -> Model -> Loaded -> ( Model, Cmd Msg )
touchMove t px model loaded =
    case t.gesture of
        Selecting ->
            ( { model
                | touch = Just { t | lastX = px }
                , drag = Maybe.map (\d -> { d | to = px }) model.drag
                , hover = Just px
              }
            , Cmd.none
            )

        Panning ->
            -- The chart follows the finger.
            pan (t.lastX - px) { model | touch = Just { t | lastX = px } } loaded

        Undecided ->
            if abs (px - t.startX) > touchSlop then
                pan (t.startX - px) { model | touch = Just { t | lastX = px, gesture = Panning } } loaded

            else
                ( { model | touch = Just { t | lastX = px } }, Cmd.none )

        Pinching _ ->
            ( model, Cmd.none )


{-| Send the selection (mouse drag or touch hold) to the host as a tag draft.
-}
finishDrag : Model -> ( Model, Cmd Msg )
finishDrag model =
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


{-| How long a finger has to stay still before it selects instead of panning, in ms.
-}
longPress : Float
longPress =
    450


{-| How far a finger may wander, in px, and still count as a tap or a hold.
-}
touchSlop : Float
touchSlop =
    8


{-| Move the visible window by `delta` pixels of the plot.
-}
pan : Float -> Model -> Loaded -> ( Model, Cmd Msg )
pan delta model loaded =
    let
        layout =
            layoutFor model loaded
    in
    moveTo (layout.visible.start + round (delta / layout.plotWidth * toFloat (visibleLength model loaded))) model loaded


{-| Show `length` ms of time (Nothing: the whole day's window), keeping the
time `anchor` at `px` from the plot's left edge.
-}
zoom : Maybe Int -> Int -> Float -> Model -> Loaded -> ( Model, Cmd Msg )
zoom length anchor px model loaded =
    let
        dayLength =
            loaded.base.end - loaded.base.start

        newLength =
            case length of
                Just l ->
                    if l >= dayLength then
                        Nothing

                    else
                        Just (max minLength l)

                Nothing ->
                    Nothing

        zoomed =
            { model | length = newLength }

        layout =
            layoutFor zoomed loaded
    in
    moveTo (anchor - round (px / layout.plotWidth * toFloat (visibleLength zoomed loaded))) zoomed loaded


{-| The shortest window zooming goes to.
-}
minLength : Int
minLength =
    2 * 3600000


{-| Zoom steps of the switch above the chart.
-}
zoomSteps : List ( String, Maybe Int )
zoomSteps =
    [ ( "Day", Nothing ), ( "12h", Just (12 * 3600000) ), ( "6h", Just (6 * 3600000) ) ]


visibleLength : Model -> Loaded -> Int
visibleLength model loaded =
    let
        dayLength =
            loaded.base.end - loaded.base.start
    in
    model.length |> Maybe.map (min dayLength) |> Maybe.withDefault dayLength


{-| Start the visible window at `start`, within the loaded data. When its
middle leaves the day's window, ask the host for the day there; the data
loaded so far covers the gap.
-}
moveTo : Int -> Model -> Loaded -> ( Model, Cmd Msg )
moveTo wanted model loaded =
    let
        length =
            visibleLength model loaded

        start =
            clamp loaded.range.start (loaded.range.end - length) wanted

        middle =
            start + length // 2

        dayInView =
            if middle >= loaded.base.start && middle < loaded.base.end then
                loaded.day

            else
                (Zone.toLocal loaded.zone middle).day

        request =
            dayInView /= loaded.day && model.pendingDay /= Just dayInView
    in
    ( { model
        | viewStart = Just start
        , hover = Nothing
        , pendingDay =
            if request then
                Just dayInView

            else
                model.pendingDay
      }
    , if request then
        send "pan" (Day.encode dayInView)

      else
        Cmd.none
    )


{-| Scrolled pixels per pixel of panning; one mouse-wheel notch moves about 1.5 hours.
-}
panSpeed : Float
panSpeed =
    0.5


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
    D.map3 (\food calendar loadRest -> loadRest food calendar)
        (D.field "food" (D.nullable Meals.inputDecoder))
        (D.oneOf [ D.field "calendar" (D.nullable Calendar.filesDecoder), D.succeed Nothing ])
        (D.map8 load
            (D.field "day" Day.decoder)
            (D.field "today" Day.decoder)
            (D.field "zone" Zone.decoder)
            (D.field "months" (D.keyValuePairs D.string))
            (D.field "tags" (D.list Tags.decoder))
            (D.field "location" (D.nullable Location.inputDecoder))
            (D.field "locationPath" D.string)
            (D.field "screen" (D.nullable Screen.inputDecoder))
        )


load : Day -> Day -> Zone -> List ( String, String ) -> List Tag -> Maybe Location.Input -> String -> Maybe Screen.Input -> Maybe Meals.Input -> Maybe (List Calendar.Event) -> Result String Loaded
load day today zone months tags locationInput locationPath screenInput foodInput calendarEvents =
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
                    base =
                        Timeline.dayWindow zone day

                    range =
                        { start = base.start - margin, end = base.end + margin }

                    points =
                        Timeline.heartRate range (List.concatMap (Store.records HeartRate) files)

                    segments =
                        List.concatMap (Store.records Sleep) files
                            |> Timeline.sleepsIn range
                            |> List.concatMap Timeline.hypnogram
                in
                { day = day
                , zone = zone
                , base = base
                , range = range
                , points = points
                , segments = segments
                , rangeTags = tags
                , allDay = Tags.onDay day tags |> List.filter (\t -> t.span.start == Nothing)
                , untagged =
                    -- The host sends the tags of these days, so "no tags" is known for them.
                    List.range -2 1
                        |> List.map (\offset -> Day.add offset day)
                        |> List.filter (\d -> Day.toInt d <= Day.toInt today && List.isEmpty (Tags.onDay d tags))
                , night =
                    Summary.index files
                        |> Dict.get (Day.toInt day)
                        |> Maybe.withDefault Summary.emptyDay
                        |> Summary.nightMetrics
                , location = Maybe.map (locationView day range) locationInput
                , activity =
                    List.concatMap (Store.records DailyActivity) files
                        |> List.concatMap Activity.slots
                        |> List.filter (\s -> s.start + 300000 > range.start && s.start < range.end)
                , locationStatus = locationStatus locationPath locationInput
                , screen =
                    screenInput
                        |> Maybe.map
                            (\input ->
                                { sessions =
                                    Screen.sessions input.now input.log.events
                                        |> List.filter (\s -> s.end > range.start && s.start < range.end)
                                , stats =
                                    Screen.dayStats input
                                        (Summary.index files |> Dict.get (Day.toInt (Day.add 1 day)) |> Maybe.andThen Summary.bedtimeMillis)
                                        day
                                }
                            )
                , food = Maybe.map (foodView zone day range) foodInput
                , calendar =
                    calendarEvents
                        |> Maybe.map
                            (\events ->
                                { timed = Calendar.timedIn range events |> List.sortBy (\( e, i ) -> ( i.start, e.title ))
                                , allDay = Calendar.allDayOn day events
                                }
                            )
                }
            )


foodView : Zone -> Day -> Interval -> Meals.Input -> FoodView
foodView zone day range input =
    { meals =
        List.range -2 1
            |> List.concatMap (\offset -> Meals.meals (Meals.eatenOn input (Day.add offset day)))
            |> List.map
                (\meal ->
                    { start = Zone.fromLocal zone meal.day meal.start
                    , end = Zone.fromLocal zone meal.day (meal.end + 10)
                    , meal = meal
                    }
                )
            |> List.filter (\m -> m.end > range.start && m.start < range.end)
    , stats = Meals.dayStats input day
    }


{-| One line on what the location log contained, so a log that doesn't parse
or isn't where the plugin looks doesn't fail silently.
-}
locationStatus : String -> Maybe Location.Input -> String
locationStatus path input =
    case input of
        Nothing ->
            "No location log at " ++ path ++ "."

        Just { settings, events, skipped } ->
            let
                count n word =
                    String.fromInt n
                        ++ " "
                        ++ word
                        ++ (if n == 1 then
                                ""

                            else
                                "s"
                           )

                last =
                    case List.reverse events of
                        e :: _ ->
                            let
                                local =
                                    Zone.toLocal settings.zone e.time
                            in
                            ", last "
                                ++ (case e.kind of
                                        Location.Leave ->
                                            "left"

                                        Location.Arrive ->
                                            "arrived"
                                   )
                                ++ " "
                                ++ longDate local.day
                                ++ " "
                                ++ Tags.clockToString (Tags.clockFromMinutes local.minutes)

                        [] ->
                            ""

                problems =
                    case skipped of
                        first :: _ ->
                            " " ++ count (List.length skipped) "line" ++ " not understood, e.g. “" ++ first ++ "”."

                        [] ->
                            ""

                daylight =
                    if settings.home == Nothing then
                        " Set home coordinates in the settings to see daylight."

                    else
                        ""
            in
            "Location log: " ++ count (List.length events) "event" ++ last ++ "." ++ problems ++ daylight


locationView : Day -> Interval -> Location.Input -> LocationView
locationView day range input =
    let
        settings =
            input.settings

        nights =
            case settings.home of
                Just home ->
                    List.range -3 2
                        |> List.map (\offset -> Day.add offset day)
                        |> List.map
                            (\d ->
                                { start = (Location.daylightOn home settings.zone d).end
                                , end = (Location.daylightOn home settings.zone (Day.add 1 d)).start
                                }
                            )
                        |> List.filter (\n -> n.end > n.start && n.end > range.start && n.start < range.end)

                Nothing ->
                    []
    in
    { spans = Location.spans settings.now range input.events
    , nights = nights
    , exposure = Location.exposure settings input.events input.weather day
    , daylightKnown = settings.home /= Nothing
    , weather = Weather.hoursIn range input.weather
    }



-- LAYOUT


type alias Layout =
    { width : Float
    , tickHours : Int
    , plotLeft : Float
    , plotWidth : Float
    , laneHeight : Float
    , lanes : Int
    , hasCalendar : Bool
    , calendarTop : Float
    , calendarPlaced : List PlacedEvent
    , hasLocation : Bool
    , hasSky : Bool
    , skyTop : Float
    , hasScreen : Bool
    , screenTop : Float
    , hasFood : Bool
    , foodTop : Float
    , hasActivity : Bool
    , activityTop : Float
    , locationTop : Float
    , stagesTop : Float
    , hrTop : Float
    , axisTop : Float
    , height : Float
    , visible : Interval
    , placed : List Placed
    , x : Int -> Float
    , timeAt : Float -> Int
    }


type alias PlacedEvent =
    { event : Calendar.Event
    , start : Int
    , end : Int
    , lane : Int
    }


left : Float
left =
    52


right : Float
right =
    12


{-| The height of a tag lane; taller on touch screens, so a tag is easier to hit.
-}
laneHeightFor : Bool -> Float
laneHeightFor touchDevice =
    if touchDevice then
        30

    else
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


locationRow : Float
locationRow =
    12


skyRow : Float
skyRow =
    20


activityRow : Float
activityRow =
    28


foodRow : Float
foodRow =
    16


calendarLane : Float
calendarLane =
    18


{-| MET at the Activity track's full height; 8 is running-level effort.
-}
activityMaxMet : Float
activityMaxMet =
    8


{-| The Sky track's full height; brighter hours are clipped to it. Full summer
sun is about 95 klx.
-}
skyMaxLux : Float
skyMaxLux =
    100000


layoutFor : Model -> Loaded -> Layout
layoutFor model loaded =
    let
        width =
            toFloat (max model.width 320)

        plotWidth =
            width - left - right

        span =
            toFloat (visibleLength model loaded)

        -- The time a tag's label covers at this zoom, plus a little air.
        labelRoom tag =
            round ((labelWidth tag.tagType + 12) / plotWidth * span)

        placed =
            Timeline.placeTags loaded.zone loaded.range labelRoom loaded.rangeTags

        lanes =
            placed |> List.map (\p -> p.lane + 1) |> List.maximum |> Maybe.withDefault 1

        -- Optional tracks stack under the tags: Calendar, Place, Sky, Screen, Food, Activity.
        laneHeight =
            laneHeightFor model.touchDevice

        afterTags =
            toFloat lanes * laneHeight

        calendarPlaced =
            loaded.calendar
                |> Maybe.map .timed
                |> Maybe.withDefault []
                |> Timeline.lanes (Tuple.second >> .start)
                    (\( event, i ) -> max i.end (i.start + round ((labelWidth event.title + 8) / plotWidth * span)))
                |> List.map (\( ( event, i ), lane ) -> { event = event, start = i.start, end = i.end, lane = lane })

        calendarLanes =
            calendarPlaced |> List.map (\p -> p.lane + 1) |> List.maximum |> Maybe.withDefault 1

        calendarTop =
            afterTags + 4

        afterCalendar =
            if loaded.calendar == Nothing then
                afterTags

            else
                calendarTop + toFloat calendarLanes * calendarLane

        locationTop =
            afterCalendar + 4

        afterPlace =
            if loaded.location == Nothing then
                afterCalendar

            else
                locationTop + locationRow

        hasSky =
            (loaded.location |> Maybe.map (.weather >> List.isEmpty >> not)) == Just True

        skyTop =
            afterPlace + 4

        afterSky =
            if hasSky then
                skyTop + skyRow

            else
                afterPlace

        hasScreen =
            loaded.screen /= Nothing

        screenTop =
            afterSky + 4

        afterScreen =
            if hasScreen then
                screenTop + locationRow

            else
                afterSky

        hasFood =
            loaded.food /= Nothing

        foodTop =
            afterScreen + 4

        afterFood =
            if hasFood then
                foodTop + foodRow

            else
                afterScreen

        hasActivity =
            not (List.isEmpty loaded.activity)

        activityTop =
            afterFood + 4

        afterActivity =
            if hasActivity then
                activityTop + activityRow

            else
                afterFood

        stagesTop =
            afterActivity + gap

        hrTop =
            stagesTop + toFloat (List.length Timeline.stages) * stageRow + gap

        axisTop =
            hrTop + hrHeight

        length =
            visibleLength model loaded

        visibleStart =
            Maybe.withDefault loaded.base.start model.viewStart

        -- Hour labels at least 48 px apart.
        tickHours =
            [ 1, 2, 3, 6, 12 ]
                |> List.filter (\h -> plotWidth * toFloat (h * 3600000) / span >= 48)
                |> List.head
                |> Maybe.withDefault 24
    in
    { width = width
    , tickHours = tickHours
    , plotLeft = left
    , plotWidth = plotWidth
    , laneHeight = laneHeight
    , lanes = lanes
    , hasCalendar = loaded.calendar /= Nothing
    , calendarTop = calendarTop
    , calendarPlaced = calendarPlaced
    , hasLocation = loaded.location /= Nothing
    , hasSky = hasSky
    , skyTop = skyTop
    , hasScreen = hasScreen
    , screenTop = screenTop
    , hasFood = hasFood
    , foodTop = foodTop
    , hasActivity = hasActivity
    , activityTop = activityTop
    , locationTop = locationTop
    , stagesTop = stagesTop
    , hrTop = hrTop
    , axisTop = axisTop
    , height = axisTop + 22
    , visible = { start = visibleStart, end = visibleStart + length }
    , placed = placed
    , x = \t -> left + toFloat (t - visibleStart) / span * plotWidth
    , timeAt = \px -> visibleStart + round (clamp 0 plotWidth px / plotWidth * span)
    }



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "atlas-timeline" ]
        (case model.loaded of
            Just loaded ->
                [ header loaded
                , problemLine model
                , if model.tilesOpen then
                    div []
                        [ tiles loaded.night
                        , dayTiles loaded
                        , button [ class "atlas-summary-less", onClick ToggleTiles ] [ text "Show less" ]
                        ]

                  else
                    summary loaded
                , allDay loaded
                , chartBar model loaded
                , chart model loaded
                , div [ class "atlas-chart-hint" ]
                    [ text
                        (if model.touchDevice then
                            "Swipe sideways to move through time, pinch to zoom, tap to see the values. Press and hold to tag a moment, hold and drag to tag a span. Tap a tag to edit it."

                         else
                            "Scroll to move through time, ⌘- or Ctrl-scroll (or pinch) to zoom. Drag across the chart to tag a span, click to tag a moment, click a tag to edit it."
                        )
                    ]
                , div [ class "atlas-chart-hint" ] [ text loaded.locationStatus ]
                , table (layoutFor model loaded) loaded
                ]

            Nothing ->
                [ problemLine model ]
        )


problemLine : Model -> Html Msg
problemLine model =
    case model.problem of
        Just p ->
            div [ class "atlas-problem" ] [ text p ]

        Nothing ->
            text ""


{-| The day with its arrows, and the two everyday buttons. Sync and the sleep
report are actions in the view's own header (src/ui/timelineView.ts).
-}
header : Loaded -> Html Msg
header loaded =
    -- Two groups, so on a narrow screen the buttons wrap below the date as a whole.
    div [ class "atlas-timeline-header" ]
        [ div [ class "atlas-timeline-date" ]
            [ button [ class "clickable-icon", attribute "aria-label" "Previous day", onClick (Navigate (Day.add -1 loaded.day)) ] [ text "‹" ]
            , datePicker loaded.day
            , button [ class "clickable-icon", attribute "aria-label" "Next day", onClick (Navigate (Day.add 1 loaded.day)) ] [ text "›" ]
            ]
        , div [ class "atlas-timeline-actions" ]
            [ button [ onClick Today ] [ text "Today" ]
            , button [ class "mod-cta", onClick AddTag ] [ text "Add tag" ]
            ]
        ]


{-| The date as a heading; a see-through date input on top of it opens the
system's date picker (styles.css stretches its picker button over the field).
-}
datePicker : Day -> Html Msg
datePicker day =
    let
        picked =
            D.at [ "target", "value" ] D.string
                |> D.andThen
                    (\s ->
                        case Day.fromString s of
                            Just d ->
                                D.succeed (Navigate d)

                            Nothing ->
                                D.fail "no day"
                    )
    in
    div [ class "atlas-date-picker" ]
        [ h4 [] [ text (longDate day) ]
        , input
            [ type_ "date"
            , value (Day.toString day)
            , attribute "aria-label" "Go to a day"
            , title "Go to a day"
            , on "change" picked
            ]
            []
        ]


{-| The night's and the day's main numbers in one line; tapping it shows the tiles.
-}
summary : Loaded -> Html Msg
summary loaded =
    let
        n =
            loaded.night

        minutes =
            Maybe.map (toFloat >> Numbers.duration)

        facts =
            List.filterMap identity
                [ Maybe.map (\v -> "Sleep " ++ String.fromInt v) n.sleepScore
                , Maybe.map (\v -> "Readiness " ++ String.fromInt v) n.readiness
                , Maybe.map (\v -> "HRV " ++ String.fromInt v ++ " ms") n.hrv
                , minutes n.totalSleep |> Maybe.map (\v -> v ++ " asleep")
                , loaded.location |> Maybe.andThen .exposure |> Maybe.map .outside |> minutes |> Maybe.map (\v -> v ++ " outside")
                , loaded.screen |> Maybe.andThen (.stats >> .total) |> minutes |> Maybe.map (\v -> v ++ " screen")
                , loaded.food |> Maybe.andThen (.stats >> .kcal) |> Maybe.map (\k -> String.fromInt (round k) ++ " kcal")
                ]
    in
    button [ class "atlas-summary", attribute "aria-expanded" "false", onClick ToggleTiles ]
        [ span []
            [ text
                (if List.isEmpty facts then
                    "No numbers for this day yet"

                 else
                    String.join " · " facts
                )
            ]
        , span [ class "atlas-summary-more" ] [ text "More ▾" ]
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
            durationTile label (Maybe.map (\v -> String.fromInt v ++ unit) value)

        durationTile label value =
            div [ class "atlas-tile" ]
                [ div [ class "atlas-tile-label" ] [ text label ]
                , div [ class "atlas-tile-value" ] [ text (Maybe.withDefault "–" value) ]
                ]
    in
    div [ class "atlas-tiles" ]
        [ tile "Sleep score" n.sleepScore ""
        , tile "Readiness" n.readiness ""
        , tile "HRV" n.hrv " ms"
        , tile "Lowest HR" n.lowestHr " bpm"
        , durationTile "Total sleep" (Maybe.map (toFloat >> Numbers.duration) n.totalSleep)
        , durationTile "Deep sleep" (Maybe.map (toFloat >> Numbers.duration) n.deepSleep)
        , div [ class "atlas-tiles-note" ] [ text "Night before this day" ]
        ]


{-| The day's time outside, when the location log is set up.
-}
dayTiles : Loaded -> Html Msg
dayTiles loaded =
    let
        tile label value =
            div [ class "atlas-tile" ]
                [ div [ class "atlas-tile-label" ] [ text label ]
                , div [ class "atlas-tile-value" ] [ text (Maybe.withDefault "–" value) ]
                ]

        minutes =
            Maybe.map (toFloat >> Numbers.duration)

        locationTiles =
            case loaded.location of
                Just location ->
                    let
                        e =
                            location.exposure
                    in
                    tile "Outside" (e |> Maybe.map .outside |> minutes)
                        :: (if location.daylightKnown then
                                [ tile "Daylight outside" (e |> Maybe.andThen .daylightOutside |> minutes)
                                , tile "First daylight outside" (e |> Maybe.andThen .firstDaylightOutside |> Maybe.map (Tags.clockFromMinutes >> Tags.clockToString))
                                , tile "Outdoor light" (e |> Maybe.andThen .outdoorLight |> Maybe.map (\l -> fixed 1 l ++ " klx·h"))
                                ]

                            else
                                []
                           )

                Nothing ->
                    []

        foodTiles =
            case loaded.food of
                Just food ->
                    let
                        clock =
                            Maybe.map (Tags.clockFromMinutes >> Tags.clockToString)
                    in
                    [ tile "Eaten" (food.stats.kcal |> Maybe.map (\k -> String.fromInt (round k) ++ " kcal"))
                    , tile "Last meal" (clock food.stats.lastMeal)
                    , tile "Last caffeine" (clock food.stats.lastCaffeine)
                    ]

                Nothing ->
                    []

        screenTiles =
            case loaded.screen of
                Just screen ->
                    [ tile "Mac screen" (minutes screen.stats.total)
                    , tile "Screen after 21:00" (minutes screen.stats.after21)
                    , tile "Screen hour before bed" (minutes screen.stats.beforeBed)
                    ]

                Nothing ->
                    []

        incomplete =
            List.filterMap identity
                [ if loaded.location /= Nothing && Maybe.andThen .exposure loaded.location == Nothing then
                    Just "location log incomplete"

                  else
                    Nothing
                , if loaded.screen /= Nothing && Maybe.andThen (.stats >> .total) loaded.screen == Nothing then
                    Just "screen log incomplete"

                  else
                    Nothing
                , case loaded.food of
                    Just food ->
                        if food.stats.kcal /= Nothing && not food.stats.timed then
                            Just "meal times unknown"

                        else
                            Nothing

                    Nothing ->
                        Nothing
                ]
    in
    if List.isEmpty locationTiles && List.isEmpty screenTiles && List.isEmpty foodTiles then
        text ""

    else
        div [ class "atlas-tiles" ]
            (locationTiles
                ++ screenTiles
                ++ foodTiles
                ++ [ div [ class "atlas-tiles-note" ] [ text (String.join " · " ("This day" :: incomplete)) ] ]
            )


allDay : Loaded -> Html Msg
allDay loaded =
    let
        events =
            loaded.calendar |> Maybe.map .allDay |> Maybe.withDefault []
    in
    if List.isEmpty loaded.allDay && List.isEmpty events then
        text ""

    else
        div [ class "atlas-allday" ]
            (span [ class "atlas-allday-label" ] [ text "All day" ]
                :: List.map (\t -> button [ class ("atlas-chip " ++ tagColor t.tagType), onClick (EditTag t) ] [ text t.tagType ]) loaded.allDay
                ++ List.map (\e -> span [ class ("atlas-chip atlas-calendar-chip " ++ calendarColor e) ] [ text e.title ]) events
            )


chart : Model -> Loaded -> Html Msg
chart model loaded =
    let
        layout =
            layoutFor model loaded
    in
    div [ class "atlas-chart", style "height" (pixels layout.height), preventDefaultOn "wheel" wheelDecoder ]
        ([ Svg.svg
            [ SA.width (String.fromFloat layout.width)
            , SA.height (String.fromFloat layout.height)
            , SA.class "atlas-svg"
            , attribute "role" "img"
            , attribute "aria-label" ("Sleep stages, heart rate and tags for " ++ Day.toString loaded.day)
            ]
            (grid layout loaded
                ++ trackLabels layout
                ++ heartRateAxis layout loaded
                ++ [ plotArea layout
                        (nightMarks layout loaded
                            ++ calendarMarks layout
                            ++ locationMarks layout loaded
                            ++ skyMarks layout loaded
                            ++ screenMarks layout loaded
                            ++ foodMarks layout loaded
                            ++ activityMarks layout loaded
                            ++ stageMarks layout loaded
                            ++ heartRateMarks layout loaded
                            ++ pointerMarks model layout
                        )
                   ]
            )
         , overlay model layout
         ]
            ++ List.map (tagMark layout) (List.filter (inView layout.visible) layout.placed)
            ++ List.filterMap (untaggedMark layout loaded) loaded.untagged
        )


{-| Above the chart: the values under the pointer, and the zoom switch. It
stays at the top of the view while the chart scrolls under it.
-}
chartBar : Model -> Loaded -> Html Msg
chartBar model loaded =
    let
        length =
            visibleLength model loaded

        step ( label, steplength ) =
            let
                active =
                    case steplength of
                        Just l ->
                            l == length

                        Nothing ->
                            model.length == Nothing
            in
            button
                [ class
                    (if active then
                        "atlas-zoom-step is-active"

                     else
                        "atlas-zoom-step"
                    )
                , attribute "aria-pressed"
                    (if active then
                        "true"

                     else
                        "false"
                    )
                , onClick (ZoomTo steplength)
                ]
                [ text label ]
    in
    div [ class "atlas-chart-bar" ]
        [ readout model (layoutFor model loaded) loaded
        , div [ class "atlas-zoom", attribute "role" "group", attribute "aria-label" "Zoom" ] (List.map step zoomSteps)
        ]


{-| Vertical or horizontal scrolling, whichever is larger, in pixels. With
Ctrl or ⌘ held it zooms; a trackpad pinch arrives as Ctrl-scrolling too.
-}
wheelDecoder : D.Decoder ( Msg, Bool )
wheelDecoder =
    D.map3
        (\zooming dy msg ->
            if zooming then
                ( WheelZoom dy, True )

            else
                ( msg, True )
        )
        (D.map2 (||) (D.field "ctrlKey" D.bool) (D.field "metaKey" D.bool))
        (D.field "deltaY" D.float)
        panDecoder


panDecoder : D.Decoder Msg
panDecoder =
    D.map3
        (\dx dy mode ->
            let
                delta =
                    if abs dx > abs dy then
                        dx

                    else
                        dy

                -- Line and page modes come from some mice; make them roughly pixels.
                scale =
                    case mode of
                        1 ->
                            16

                        2 ->
                            400

                        _ ->
                            1
            in
            Wheel (delta * scale)
        )
        (D.field "deltaX" D.float)
        (D.field "deltaY" D.float)
        (D.field "deltaMode" D.int)


{-| The plotted marks, in an inner SVG covering exactly the plot area. An inner
SVG clips to its own box, so panned data never spills into the labels; its
viewBox keeps the outer coordinates. (A clipPath referenced by id doesn't clip
inside Obsidian.)
-}
plotArea : Layout -> List (Svg Msg) -> Svg Msg
plotArea layout marks =
    Svg.svg
        [ SA.x (String.fromFloat layout.plotLeft)
        , SA.y "0"
        , SA.width (String.fromFloat layout.plotWidth)
        , SA.height (String.fromFloat layout.axisTop)
        , SA.viewBox
            (String.join " "
                (List.map String.fromFloat [ layout.plotLeft, 0, layout.plotWidth, layout.axisTop ])
            )
        , SA.overflow "hidden"
        , attribute "style" "overflow: hidden"
        ]
        marks


{-| A quiet "no tags" button in the Tags track of a day without any tag, at
noon or wherever the day's waking hours (8:00–22:00) are in view.
-}
untaggedMark : Layout -> Loaded -> Day -> Maybe (Html Msg)
untaggedMark layout loaded day =
    let
        from =
            max (Zone.fromLocal loaded.zone day (8 * 60)) layout.visible.start

        to =
            min (Zone.fromLocal loaded.zone day (22 * 60)) layout.visible.end

        noon =
            clamp from to (Zone.fromLocal loaded.zone day (12 * 60))

        label =
            "No tags on " ++ Zone.weekdayName day ++ " · add"
    in
    if to - from < 2 * 3600000 then
        Nothing

    else
        Just
            (button
                [ class "atlas-untagged"
                , style "left" (pixels (layout.x noon))
                , style "top" "3px"
                , style "height" (pixels (layout.laneHeight - 6))
                , attribute "aria-label" ("Add tags for " ++ longDate day)
                , onClick (AddTagFor day)
                ]
                [ text label ]
            )


inView : Interval -> Placed -> Bool
inView visible placed =
    Maybe.withDefault placed.start placed.end >= visible.start && placed.start <= visible.end


{-| Shade between sunset and sunrise, behind everything else.
-}
nightMarks : Layout -> Loaded -> List (Svg Msg)
nightMarks layout loaded =
    loaded.location
        |> Maybe.map .nights
        |> Maybe.withDefault []
        |> List.map
            (\n ->
                Svg.rect
                    [ SA.x (String.fromFloat (layout.x n.start))
                    , SA.y "0"
                    , SA.width (String.fromFloat (max 0 (layout.x n.end - layout.x n.start)))
                    , SA.height (String.fromFloat layout.axisTop)
                    , SA.class "atlas-night"
                    ]
                    []
            )


{-| Estimated outdoor illuminance per hour, as a step area growing from the
track's baseline.
-}
skyMarks : Layout -> Loaded -> List (Svg Msg)
skyMarks layout loaded =
    if not layout.hasSky then
        []

    else
        loaded.location
            |> Maybe.map .weather
            |> Maybe.withDefault []
            |> List.filter (\h -> h.radiation > 0)
            |> List.map
                (\h ->
                    let
                        height =
                            min 1 (Weather.lux h / skyMaxLux) * skyRow

                        x1 =
                            layout.x h.start
                    in
                    Svg.rect
                        [ SA.x (String.fromFloat x1)
                        , SA.y (String.fromFloat (layout.skyTop + skyRow - height))
                        , SA.width (String.fromFloat (max 1 (layout.x (h.start + 3600000) - x1)))
                        , SA.height (String.fromFloat height)
                        , SA.class "atlas-sky"
                        ]
                        []
                )


{-| Calendar events as bars with their titles, in lanes so neither overlaps;
each calendar has its own color.
-}
calendarMarks : Layout -> List (Svg Msg)
calendarMarks layout =
    layout.calendarPlaced
        |> List.filter (\p -> p.end >= layout.visible.start && p.start <= layout.visible.end)
        |> List.concatMap
            (\p ->
                let
                    x1 =
                        layout.x p.start

                    y =
                        layout.calendarTop + toFloat p.lane * calendarLane

                    color =
                        calendarColor p.event
                in
                [ Svg.rect
                    [ SA.x (String.fromFloat x1)
                    , SA.y (String.fromFloat (y + 1))
                    , SA.width (String.fromFloat (max 2 (layout.x p.end - x1)))
                    , SA.height (String.fromFloat (calendarLane - 2))
                    , SA.rx "3"
                    , SA.class ("atlas-calendar " ++ color)
                    ]
                    []
                , Svg.text_
                    [ SA.x (String.fromFloat (max x1 layout.plotLeft + 4))
                    , SA.y (String.fromFloat (y + calendarLane - 5))
                    , SA.class "atlas-calendar-label"
                    ]
                    [ Svg.text p.event.title ]
                ]
            )


calendarColor : Calendar.Event -> String
calendarColor event =
    tagColor event.calendarId


{-| When this Mac's display was on, as bars in the Screen track.
-}
screenMarks : Layout -> Loaded -> List (Svg Msg)
screenMarks layout loaded =
    loaded.screen
        |> Maybe.map .sessions
        |> Maybe.withDefault []
        |> List.map
            (\s ->
                Svg.rect
                    [ SA.x (String.fromFloat (layout.x s.start))
                    , SA.y (String.fromFloat layout.screenTop)
                    , SA.width (String.fromFloat (max 1 (layout.x s.end - layout.x s.start)))
                    , SA.height (String.fromFloat locationRow)
                    , SA.rx "2"
                    , SA.class "atlas-screen"
                    ]
                    []
            )


{-| Meals in the Food track, as tall as their size, with a tick at each entry
in the categories caffeine or alcohol.
-}
foodMarks : Layout -> Loaded -> List (Svg Msg)
foodMarks layout loaded =
    let
        meals =
            loaded.food |> Maybe.map .meals |> Maybe.withDefault []

        height size =
            case size of
                Meals.Snack ->
                    6

                Meals.RegularMeal ->
                    11

                Meals.LargeMeal ->
                    foodRow

        bar m =
            Svg.rect
                [ SA.x (String.fromFloat (layout.x m.start))
                , SA.y (String.fromFloat (layout.foodTop + foodRow - height m.meal.size))
                , SA.width (String.fromFloat (max 3 (layout.x m.end - layout.x m.start)))
                , SA.height (String.fromFloat (height m.meal.size))
                , SA.rx "2"
                , SA.class "atlas-food"
                ]
                []

        ticks m =
            m.meal.items
                |> List.filterMap
                    (\item ->
                        let
                            kind =
                                if List.member "alcohol" item.categories then
                                    Just "atlas-food-alcohol"

                                else if List.member "caffeine" item.categories then
                                    Just "atlas-food-caffeine"

                                else
                                    Nothing
                        in
                        Maybe.map2
                            (\k minute ->
                                Svg.rect
                                    [ SA.x (String.fromFloat (layout.x (m.start + (minute - m.meal.start) * 60000) - 1))
                                    , SA.y (String.fromFloat layout.foodTop)
                                    , SA.width "3"
                                    , SA.height (String.fromFloat foodRow)
                                    , SA.class k
                                    ]
                                    []
                            )
                            kind
                            item.minute
                    )
    in
    List.map bar meals ++ List.concatMap ticks meals


{-| One bar per 5 minutes, as tall as the MET above resting (1 MET). Hours the
ring wasn't worn stay empty.
-}
activityMarks : Layout -> Loaded -> List (Svg Msg)
activityMarks layout loaded =
    loaded.activity
        |> List.filterMap
            (\slot ->
                case ( slot.met, slot.level ) of
                    ( _, Just Activity.NonWear ) ->
                        Nothing

                    ( Just met, _ ) ->
                        let
                            height =
                                clamp 0 1 ((met - 1) / (activityMaxMet - 1)) * activityRow

                            x1 =
                                layout.x slot.start
                        in
                        if height < 0.5 then
                            Nothing

                        else
                            Just
                                (Svg.rect
                                    [ SA.x (String.fromFloat x1)
                                    , SA.y (String.fromFloat (layout.activityTop + activityRow - height))
                                    , SA.width (String.fromFloat (max 1 (layout.x (slot.start + 300000) - x1)))
                                    , SA.height (String.fromFloat height)
                                    , SA.class ("atlas-activity " ++ activityClass slot.level)
                                    ]
                                    []
                                )

                    _ ->
                        Nothing
            )


{-| Outside as a bar, home as a thin line, unknown left empty.
-}
locationMarks : Layout -> Loaded -> List (Svg Msg)
locationMarks layout loaded =
    loaded.location
        |> Maybe.map .spans
        |> Maybe.withDefault []
        |> List.filterMap
            (\s ->
                let
                    x1 =
                        layout.x s.start

                    w =
                        String.fromFloat (max 1 (layout.x s.end - x1))
                in
                case s.place of
                    Outside ->
                        Just (Svg.rect [ SA.x (String.fromFloat x1), SA.y (String.fromFloat layout.locationTop), SA.width w, SA.height (String.fromFloat locationRow), SA.rx "2", SA.class "atlas-outside" ] [])

                    Home ->
                        Just (Svg.rect [ SA.x (String.fromFloat x1), SA.y (String.fromFloat (layout.locationTop + locationRow / 2 - 1)), SA.width w, SA.height "2", SA.class "atlas-home" ] [])

                    Unknown ->
                        Nothing
            )


pixels : Float -> String
pixels v =
    String.fromFloat v ++ "px"


grid : Layout -> Loaded -> List (Svg Msg)
grid layout loaded =
    let
        ticks =
            Timeline.hourTicks loaded.zone layout.visible layout.tickHours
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
                        "atlas-grid atlas-grid-midnight"

                     else
                        "atlas-grid"
                    )
                ]
                []
            , Svg.text_
                [ SA.x (String.fromFloat (layout.x t)), SA.y (String.fromFloat (layout.axisTop + 15)), SA.class "atlas-axis-label", SA.textAnchor "middle" ]
                [ Svg.text label ]
            ]
        )
        ticks
        ++ [ Svg.line
                [ SA.x1 (String.fromFloat layout.plotLeft)
                , SA.x2 (String.fromFloat (layout.plotLeft + layout.plotWidth))
                , SA.y1 (String.fromFloat layout.axisTop)
                , SA.y2 (String.fromFloat layout.axisTop)
                , SA.class "atlas-baseline"
                ]
                []
           ]


trackLabels : Layout -> List (Svg Msg)
trackLabels layout =
    let
        label y t =
            Svg.text_ [ SA.x "0", SA.y (String.fromFloat y), SA.class "atlas-track-label" ] [ Svg.text t ]
    in
    label (layout.laneHeight / 2 + 4) "Tags"
        :: (if layout.hasCalendar then
                [ label (layout.calendarTop + 13) "Calendar" ]

            else
                []
           )
        ++ (if layout.hasLocation then
                label (layout.locationTop + 10) "Place"
                    :: (if layout.hasSky then
                            [ label (layout.skyTop + 14) "Sky" ]

                        else
                            []
                       )

            else
                []
           )
        ++ (if layout.hasScreen then
                [ label (layout.screenTop + 10) "Screen" ]

            else
                []
           )
        ++ (if layout.hasFood then
                [ label (layout.foodTop + 13) "Food" ]

            else
                []
           )
        ++ (if layout.hasActivity then
                [ label (layout.activityTop + 18) "Activity" ]

            else
                []
           )
        ++ List.indexedMap (\i stage -> label (layout.stagesTop + toFloat i * stageRow + 11) (Timeline.stageLabel stage)) Timeline.stages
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
    "atlas-stage atlas-stage-" ++ String.toLower (Timeline.stageLabel stage)


stageMarks : Layout -> Loaded -> List (Svg Msg)
stageMarks layout loaded =
    if List.isEmpty loaded.segments then
        [ Svg.text_ [ SA.x (String.fromFloat (layout.plotLeft + 4)), SA.y (String.fromFloat (layout.stagesTop + 30)), SA.class "atlas-empty" ]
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


heartRateScale : Layout -> Loaded -> { y : Float -> Float, ticks : List Int }
heartRateScale layout loaded =
    let
        scale =
            Timeline.bpmScale loaded.points
    in
    { y = \bpm -> layout.hrTop + hrHeight - (bpm - toFloat scale.min) / toFloat (scale.max - scale.min) * hrHeight
    , ticks = scale.ticks
    }


{-| Grid lines and tick labels; the labels sit left of the plot area.
-}
heartRateAxis : Layout -> Loaded -> List (Svg Msg)
heartRateAxis layout loaded =
    let
        { y, ticks } =
            heartRateScale layout loaded
    in
    List.concatMap
        (\tick ->
            [ Svg.line
                [ SA.x1 (String.fromFloat layout.plotLeft)
                , SA.x2 (String.fromFloat (layout.plotLeft + layout.plotWidth))
                , SA.y1 (String.fromFloat (y (toFloat tick)))
                , SA.y2 (String.fromFloat (y (toFloat tick)))
                , SA.class "atlas-grid"
                ]
                []
            , Svg.text_
                [ SA.x (String.fromFloat (layout.plotLeft - 6)), SA.y (String.fromFloat (y (toFloat tick) + 4)), SA.class "atlas-axis-label", SA.textAnchor "end" ]
                [ Svg.text (String.fromInt tick) ]
            ]
        )
        ticks


{-| The smoothed line, and a faint straight line across each gap where the ring
recorded nothing, so a gap reads as "no reading" rather than a broken chart.
-}
heartRateMarks : Layout -> Loaded -> List (Svg Msg)
heartRateMarks layout loaded =
    let
        { y } =
            heartRateScale layout loaded

        runs =
            Timeline.smooth 15 loaded.points

        line run =
            case run of
                [ single ] ->
                    Svg.circle [ SA.cx (String.fromFloat (layout.x single.time)), SA.cy (String.fromFloat (y single.bpm)), SA.r "1.5", SA.class "atlas-hr-dot" ] []

                _ ->
                    Svg.path
                        [ SA.d (curve (List.map (\p -> ( layout.x p.time, y p.bpm )) run))
                        , SA.class "atlas-hr-line"
                        ]
                        []

        bridge before after =
            Maybe.map2
                (\a b ->
                    Svg.line
                        [ SA.x1 (String.fromFloat (layout.x a.time))
                        , SA.y1 (String.fromFloat (y a.bpm))
                        , SA.x2 (String.fromFloat (layout.x b.time))
                        , SA.y2 (String.fromFloat (y b.bpm))
                        , SA.class "atlas-hr-gap"
                        ]
                        []
                )
                (List.head (List.reverse before))
                (List.head after)
    in
    if List.isEmpty loaded.points then
        [ Svg.text_ [ SA.x (String.fromFloat (layout.plotLeft + 4)), SA.y (String.fromFloat (layout.hrTop + hrHeight / 2)), SA.class "atlas-empty" ]
            [ Svg.text "No heart-rate data" ]
        ]

    else
        List.filterMap identity (List.map2 bridge runs (List.drop 1 runs))
            ++ List.map line runs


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
                        , SA.class "atlas-crosshair"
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
                        , SA.class "atlas-selection"
                        ]
                        []
                    ]

                Nothing ->
                    []
    in
    selection ++ crosshair


{-| Takes the pointer over the plot; tag marks sit above it so they stay clickable.

A mouse hovers, drags to select, scrolls to pan and zooms with Ctrl or ⌘. A
finger taps to see the values, swipes sideways to pan and holds to select;
two fingers zoom. Up and down a finger scrolls the view (`touch-action: pan-y`),
except while selecting or zooming.

-}
overlay : Model -> Layout -> Html Msg
overlay model layout =
    let
        -- A touch keeps sending its events here even when it leaves the plot,
        -- so offsetX can fall outside it; the plot clamps it where it matters.
        byPointer onMouse onTouch =
            D.map3
                (\kind id x ->
                    if kind == "touch" then
                        onTouch { id = id, x = x }

                    else
                        onMouse x
                )
                (D.field "pointerType" D.string)
                (D.field "pointerId" D.int)
                (D.field "offsetX" D.float)

        holding =
            case Maybe.map .gesture model.touch of
                Just Selecting ->
                    True

                Just (Pinching _) ->
                    True

                _ ->
                    False
    in
    div
        [ class "atlas-hit"
        , style "left" (pixels layout.plotLeft)
        , style "width" (pixels layout.plotWidth)
        , style "height" (pixels layout.axisTop)
        , on "pointerdown" (byPointer DragStart TouchStart)
        , on "pointermove" (byPointer Hover TouchMove)
        , on "pointerup" (byPointer (\_ -> NoOp) TouchEnd)
        , on "pointercancel" (D.succeed TouchCancel)

        -- A finger lifts off with a pointerleave; the tapped values stay.
        , on "pointerleave" (byPointer (\_ -> Leave) (\_ -> NoOp))

        -- While selecting or pinching, the view mustn't scroll away.
        , preventDefaultOn "touchmove" (D.succeed ( NoOp, holding ))
        ]
        []


{-| The CSS class giving a tag its color (styles.css: .atlas-tag-color-1 … 8).
-}
tagColor : String -> String
tagColor tagType =
    "atlas-tag-color-" ++ String.fromInt (Tags.colorSlot tagType)


{-| Activity bars are colored by Oura's class, light to dark green.
-}
activityClass : Maybe Activity.Level -> String
activityClass level =
    case level of
        Just Activity.High ->
            "atlas-activity-high"

        Just Activity.Medium ->
            "atlas-activity-medium"

        Just Activity.Low ->
            "atlas-activity-low"

        _ ->
            "atlas-activity-inactive"


{-| Estimated width of a tag label in pixels (small UI font).
-}
labelWidth : String -> Float
labelWidth text =
    toFloat (String.length text) * 6.5 + 8


tagMark : Layout -> Placed -> Html Msg
tagMark layout placed =
    let
        top =
            toFloat placed.lane * layout.laneHeight + 3

        h =
            layout.laneHeight - 6

        x1 =
            max (layout.x placed.start) layout.plotLeft

        labelPx =
            labelWidth placed.tag.tagType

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
            if lx + labelPx <= limit then
                [ span
                    [ class
                        (if inside then
                            "atlas-tag-label atlas-tag-label-inside"

                         else
                            "atlas-tag-label"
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
                    ( div [ class "atlas-tag-mark atlas-tag-point", style "left" "-5px", style "top" (pixels (h / 2 - 5)) ] []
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
                            w >= labelPx
                    in
                    ( div [ class "atlas-tag-mark", style "width" (pixels w), style "height" (pixels h) ] []
                    , if inside then
                        label (x1 + 4) True

                      else
                        label (x2 + 4) False
                    )
    in
    button
        [ class ("atlas-tag " ++ tagColor placed.tag.tagType)
        , style "left" (pixels x1)
        , style "top" (pixels top)
        , style "height" (pixels h)
        , title description
        , attribute "aria-label" description
        , onClick (EditTag placed.tag)
        ]
        (mark :: labels)


{-| The values at the crosshair, in a fixed strip rather than a box over the
chart, so nothing under the pointer or finger gets covered.
-}
readout : Model -> Layout -> Loaded -> Html Msg
readout model layout loaded =
    case model.hover of
        Nothing ->
            div [ class "atlas-readout atlas-readout-empty" ]
                [ text
                    (if model.touchDevice then
                        "Tap the chart to see the values there."

                     else
                        "Point at the chart to see the values there."
                    )
                ]

        Just h ->
            let
                time =
                    layout.timeAt h

                local =
                    Zone.toLocal loaded.zone time

                clock =
                    Tags.clockToString (Tags.clockFromMinutes local.minutes)

                row key value label =
                    div [ class "atlas-readout-row", title label ]
                        [ span [ class ("atlas-key " ++ key) ] []
                        , span [ class "atlas-readout-value" ] [ text value ]
                        , span [ class "atlas-readout-label" ] [ text label ]
                        ]

                content =
                    case model.drag of
                        Just d ->
                            let
                                draft =
                                    Timeline.selectionToDraft loaded.zone (layout.timeAt d.from) (layout.timeAt d.to)
                            in
                            [ div [ class "atlas-readout-time" ] [ text (String.replace "-" "–" draft.time) ]
                            , div [ class "atlas-readout-label" ]
                                [ text
                                    (if model.touchDevice then
                                        "Lift to tag"

                                     else
                                        "Release to tag"
                                    )
                                ]
                            ]

                        Nothing ->
                            div [ class "atlas-readout-time" ] [ text (Zone.weekdayName local.day ++ " " ++ clock) ]
                                :: row "atlas-key-hr"
                                    (Timeline.nearest loaded.points time |> Maybe.map (\p -> String.fromInt p.bpm ++ " bpm") |> Maybe.withDefault "–")
                                    "Heart rate"
                                :: (loaded.location
                                        |> Maybe.map .spans
                                        |> Maybe.withDefault []
                                        |> List.filter (\s -> s.start <= time && time < s.end)
                                        |> List.map (\s -> row (placeKey s.place) (Location.placeLabel s.place) "Location")
                                   )
                                ++ (loaded.location
                                        |> Maybe.map .weather
                                        |> Maybe.andThen (\hours -> Weather.hourAt hours time)
                                        |> Maybe.map
                                            (\skyHour ->
                                                row "atlas-key-sky"
                                                    ("≈ "
                                                        ++ String.fromInt (round (Weather.lux skyHour / 1000))
                                                        ++ " klx"
                                                        ++ (skyHour.cloudCover |> Maybe.map (\c -> " · " ++ String.fromInt c ++ "% cloud") |> Maybe.withDefault "")
                                                    )
                                                    "Outdoors"
                                            )
                                        |> Maybe.map List.singleton
                                        |> Maybe.withDefault []
                                   )
                                ++ (loaded.screen
                                        |> Maybe.map .sessions
                                        |> Maybe.withDefault []
                                        |> List.filter (\s -> s.start <= time && time < s.end)
                                        |> List.take 1
                                        |> List.map (\_ -> row "atlas-key-screen" "On" "Mac screen")
                                   )
                                ++ (loaded.food
                                        |> Maybe.map .meals
                                        |> Maybe.withDefault []
                                        |> List.filter (\m -> m.start <= time && time < m.end)
                                        |> List.take 1
                                        |> List.map
                                            (\m ->
                                                row "atlas-key-food"
                                                    (Meals.sizeLabel m.meal.size ++ " · " ++ String.fromInt (round m.meal.kcal) ++ " kcal")
                                                    (m.meal.items |> List.map (\i -> i.food ++ " " ++ String.fromInt i.grams ++ " g") |> String.join ", ")
                                            )
                                   )
                                ++ (Activity.slotAt loaded.activity time
                                        |> Maybe.map
                                            (\slot ->
                                                row "atlas-key-activity"
                                                    ([ Maybe.map (\m -> fixed 1 m ++ " MET") slot.met
                                                     , Maybe.map Activity.levelLabel slot.level
                                                     ]
                                                        |> List.filterMap identity
                                                        |> String.join " · "
                                                    )
                                                    "Activity"
                                            )
                                        |> Maybe.map List.singleton
                                        |> Maybe.withDefault []
                                   )
                                ++ (loaded.segments
                                        |> List.filter (\s -> s.start <= time && time < s.end)
                                        |> List.map (\s -> row (stageClass s.stage |> String.replace "atlas-stage " "atlas-key-stage ") (Timeline.stageLabel s.stage) "Sleep stage")
                                   )
                                ++ (layout.placed
                                        |> List.filter (\p -> p.start <= time && time < Maybe.withDefault (p.start + 15 * 60000) p.end)
                                        |> List.map (\p -> row ("atlas-key-tag " ++ tagColor p.tag.tagType) p.tag.tagType (Tags.formatSpan p.tag.span))
                                   )
                                ++ (layout.calendarPlaced
                                        |> List.filter (\p -> p.start <= time && time < p.end)
                                        |> List.map
                                            (\p ->
                                                row ("atlas-key-tag " ++ calendarColor p.event)
                                                    p.event.title
                                                    (clockAt loaded.zone p.start ++ "–" ++ clockAt loaded.zone p.end ++ " · " ++ p.event.calendar)
                                            )
                                   )
            in
            div [ class "atlas-readout" ] content


clockAt : Zone -> Int -> String
clockAt zone ms =
    Tags.clockToString (Tags.clockFromMinutes (Zone.toLocal zone ms).minutes)


placeKey : Place -> String
placeKey place =
    case place of
        Outside ->
            "atlas-key-outside"

        Home ->
            "atlas-key-home"

        Unknown ->
            "atlas-key-unknown"


{-| The visible window per hour, starting at the full hour.
-}
table : Layout -> Loaded -> Html Msg
table layout loaded =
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

        first =
            Zone.toLocal loaded.zone layout.visible.start

        hours =
            { start = Zone.fromLocal loaded.zone first.day ((first.minutes // 60) * 60), end = layout.visible.end }

        outside =
            loaded.location
                |> Maybe.map (.spans >> List.filter (\s -> s.place == Outside) >> List.map (\s -> { start = s.start, end = s.end }))
                |> Maybe.withDefault []

        withLocation =
            loaded.location /= Nothing

        hourMet start =
            loaded.activity
                |> List.filter (\s -> s.start >= start && s.start < start + 3600000)
                |> List.filterMap .met
                |> Activity.meanMet

        onlyWithLocation list =
            if withLocation then
                list

            else
                []

        screenSessions =
            loaded.screen |> Maybe.map .sessions

        onlyWithScreen list =
            if screenSessions == Nothing then
                []

            else
                list

        hourScreen start =
            Screen.minutesIn (Maybe.withDefault [] screenSessions) { start = start, end = start + 3600000 }

        onlyWithFood list =
            if loaded.food == Nothing then
                []

            else
                list

        onlyWithCalendar list =
            if loaded.calendar == Nothing then
                []

            else
                list

        hourEvents start =
            layout.calendarPlaced
                |> List.filter (\p -> p.end > start && p.start < start + 3600000)
                |> List.map (.event >> .title)

        -- Each entry counted in the hour it was eaten.
        hourKcal start =
            loaded.food
                |> Maybe.map .meals
                |> Maybe.withDefault []
                |> List.concatMap (\m -> List.map (\item -> ( m.start + (Maybe.withDefault m.meal.start item.minute - m.meal.start) * 60000, item )) m.meal.items)
                |> List.filter (\( t, _ ) -> t >= start && t < start + 3600000)
                |> List.filterMap (Tuple.second >> .kcal)
                |> List.sum
                |> round
    in
    div [ class "atlas-table" ]
        [ Html.h6 [] [ text "Per hour" ]
        , Html.table []
            [ Html.thead [] [ Html.tr [] (List.map (\h -> Html.th [] [ text h ]) ([ "Hour", "Avg HR", "Min HR", "Max HR", "Avg MET", "Sleep", "Tags" ] ++ onlyWithCalendar [ "Calendar" ] ++ onlyWithLocation [ "Outside" ] ++ onlyWithScreen [ "Screen" ] ++ onlyWithFood [ "Food" ])) ]
            , Html.tbody []
                (List.map
                    (\r ->
                        Html.tr []
                            ([ cell (hourLabel r.start)
                             , cell (maybeInt r.avgHr)
                             , cell (maybeInt r.minHr)
                             , cell (maybeInt r.maxHr)
                             , cell (hourMet r.start |> Maybe.map (fixed 1) |> Maybe.withDefault "–")
                             , cell (r.stageMinutes |> List.map (\( s, m ) -> Timeline.stageLabel s ++ " " ++ String.fromInt m ++ "m") |> String.join ", ")
                             , cell (String.join ", " r.tagTypes)
                             ]
                                ++ onlyWithCalendar [ cell (String.join ", " (hourEvents r.start)) ]
                                ++ onlyWithLocation
                                    [ cell
                                        (if r.outsideMinutes > 0 then
                                            String.fromInt r.outsideMinutes ++ "m"

                                         else
                                            ""
                                        )
                                    ]
                                ++ onlyWithScreen
                                    [ cell
                                        (if hourScreen r.start > 0 then
                                            String.fromInt (hourScreen r.start) ++ "m"

                                         else
                                            ""
                                        )
                                    ]
                                ++ onlyWithFood
                                    [ cell
                                        (if hourKcal r.start > 0 then
                                            String.fromInt (hourKcal r.start) ++ " kcal"

                                         else
                                            ""
                                        )
                                    ]
                            )
                    )
                    (Timeline.hourRows hours loaded.points loaded.segments layout.placed outside
                        -- Hours without anything to show are left out.
                        |> List.filter
                            (\r ->
                                r.avgHr
                                    /= Nothing
                                    || not (List.isEmpty r.stageMinutes)
                                    || not (List.isEmpty r.tagTypes)
                                    || not (List.isEmpty (hourEvents r.start))
                                    || r.outsideMinutes
                                    > 0
                                    || hourMet r.start
                                    /= Nothing
                                    || hourScreen r.start
                                    > 0
                                    || hourKcal r.start
                                    > 0
                            )
                    )
                )
            ]
        ]
