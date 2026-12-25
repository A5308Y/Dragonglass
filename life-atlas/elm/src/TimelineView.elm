port module TimelineView exposing (main)

{-| One day: the evening before, the night's sleep stages and heart rate, and
the day's tags. Drag across the chart to tag a span; scroll to pan through
time, across days.

The host sends the month files, tags and time zone for the day; this program
does the rest and asks the host to navigate or open the tag dialog.

-}

import Atlas.Activity as Activity
import Atlas.Calendar as Calendar
import Atlas.CheckIns as CheckIns exposing (CheckIn)
import Atlas.Day as Day exposing (Day)
import Atlas.Location as Location exposing (Exposure, Place(..))
import Atlas.Moods as Moods exposing (Mood)
import Atlas.Numbers as Numbers
import Atlas.Report exposing (fixed)
import Atlas.Screen as Screen
import Atlas.Sessions as Sessions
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
import Html.Attributes exposing (attribute, class, classList, style, type_, value)
import Html.Events exposing (on, onClick, preventDefaultOn, stopPropagationOn)
import Json.Decode as D
import Json.Encode as E
import Kit.Date
import Kit.Ui as Ui
import Process
import Svg exposing (Svg)
import Svg.Attributes as SA
import Svg.Events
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

    -- Oura's workouts and sessions, when there are any in the months around the day, and the day's own.
    , sessions : Maybe { near : List Sessions.Session, today : List Sessions.Session }

    -- This Mac's display-on stretches, and the day's screen minutes.
    , screen : Maybe ScreenView

    -- Meals from the calorie log, when there is one.
    , food : Maybe FoodView

    -- Dragonglass's check-ins and the mood check-ins of the loaded range, when there are any.
    , checkIns : Maybe { surveys : List CheckIn, moods : List Mood }

    -- Google Calendar events, when the calendar is turned on.
    , calendar : Maybe CalendarView

    -- What was read from the location log, or why there is nothing.
    , locationStatus : { text : String, problem : Bool }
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

    -- On a phone, More opens what the bar leaves out.
    , controlsOpen : Bool

    -- The per-hour table, folded away until asked for.
    , tableOpen : Bool

    -- Tracks folded to a thin row (trackKey); kept in the view's state by the host.
    , hidden : List String

    -- When the data was imported on this device, if it ever was; in the host's words.
    , freshness : Maybe Freshness

    -- A finger on the plot, and a count that tells a long press's timer
    -- whether it still belongs to the current touch.
    , touch : Maybe Touch
    , touchCount : Int
    }


type alias Freshness =
    { text : String
    , problem : Bool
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
    | ToggleControls
    | ToggleTable
    | ToggleTrack Track
    | Key Shortcut


{-| The chart's tracks under the tags, top to bottom; each can be folded.
-}
type Track
    = CalendarTrack
    | PlaceTrack
    | SkyTrack
    | ScreenTrack
    | FoodTrack
    | CheckInTrack
    | SessionTrack
    | ActivityTrack
    | SleepTrack
    | HeartTrack


trackKey : Track -> String
trackKey track =
    case track of
        CalendarTrack ->
            "calendar"

        PlaceTrack ->
            "place"

        SkyTrack ->
            "sky"

        ScreenTrack ->
            "screen"

        FoodTrack ->
            "food"

        CheckInTrack ->
            "checkins"

        SessionTrack ->
            "sessions"

        ActivityTrack ->
            "activity"

        SleepTrack ->
            "sleep"

        HeartTrack ->
            "heart"


trackName : Track -> String
trackName track =
    case track of
        CalendarTrack ->
            "Calendar"

        PlaceTrack ->
            "Place"

        SkyTrack ->
            "Sky"

        ScreenTrack ->
            "Screen"

        FoodTrack ->
            "Food"

        CheckInTrack ->
            "Check-in"

        SessionTrack ->
            "Sessions"

        ActivityTrack ->
            "Activity"

        SleepTrack ->
            "Sleep"

        HeartTrack ->
            "HR"


{-| Keys while the timeline has the focus.
-}
type Shortcut
    = Earlier
    | Later
    | PreviousDay
    | NextDay
    | ShowToday
    | NewTag
    | ZoomIn
    | ZoomOut
    | WholeDay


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
      , controlsOpen = False
      , tableOpen = False
      , hidden = []
      , freshness = Nothing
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

                Ok (Hidden hidden) ->
                    ( { model | hidden = hidden }, Cmd.none )

                Ok (Fresh freshness) ->
                    ( { model | freshness = freshness }, Cmd.none )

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

        ToggleControls ->
            ( { model | controlsOpen = not model.controlsOpen }, Cmd.none )

        ToggleTable ->
            ( { model | tableOpen = not model.tableOpen }, Cmd.none )

        ToggleTrack track ->
            let
                key =
                    trackKey track

                hidden =
                    if List.member key model.hidden then
                        List.filter ((/=) key) model.hidden

                    else
                        key :: model.hidden
            in
            ( { model | hidden = hidden, hover = Nothing }, send "hidden" (E.list E.string hidden) )

        Key shortcut ->
            case model.loaded of
                Just loaded ->
                    shortcutUpdate shortcut model loaded

                Nothing ->
                    ( model, Cmd.none )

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


shortcutUpdate : Shortcut -> Model -> Loaded -> ( Model, Cmd Msg )
shortcutUpdate shortcut model loaded =
    let
        layout =
            layoutFor model loaded

        middle =
            layout.plotWidth / 2

        zoomBy factor =
            zoom (Just (round (toFloat (visibleLength model loaded) * factor))) (layout.timeAt middle) middle model loaded
    in
    case shortcut of
        Earlier ->
            pan (-layout.plotWidth / 6) model loaded

        Later ->
            pan (layout.plotWidth / 6) model loaded

        PreviousDay ->
            update (Navigate (Day.add -1 loaded.day)) model

        NextDay ->
            update (Navigate (Day.add 1 loaded.day)) model

        ShowToday ->
            update Today model

        NewTag ->
            update AddTag model

        ZoomIn ->
            zoomBy 0.5

        ZoomOut ->
            zoomBy 2

        WholeDay ->
            update (ZoomTo Nothing) model


{-| A key the timeline handles, unless it was typed into a field or comes with
a modifier (those belong to Obsidian's hotkeys). Handled keys go no further.
-}
keyDecoder : D.Decoder { message : Msg, stopPropagation : Bool, preventDefault : Bool }
keyDecoder =
    D.map3
        (\key modified tag ->
            if modified || List.member tag [ "INPUT", "TEXTAREA", "SELECT" ] then
                Nothing

            else
                case key of
                    "ArrowLeft" ->
                        Just Earlier

                    "ArrowRight" ->
                        Just Later

                    "[" ->
                        Just PreviousDay

                    "]" ->
                        Just NextDay

                    "t" ->
                        Just ShowToday

                    "n" ->
                        Just NewTag

                    "+" ->
                        Just ZoomIn

                    "=" ->
                        Just ZoomIn

                    "-" ->
                        Just ZoomOut

                    "0" ->
                        Just WholeDay

                    _ ->
                        Nothing
        )
        (D.field "key" D.string)
        (D.map3 (\c m a -> c || m || a) (D.field "ctrlKey" D.bool) (D.field "metaKey" D.bool) (D.field "altKey" D.bool))
        (D.oneOf [ D.at [ "target", "tagName" ] D.string, D.succeed "" ])
        |> D.andThen
            (\shortcut ->
                case shortcut of
                    Just s ->
                        D.succeed { message = Key s, stopPropagation = True, preventDefault = True }

                    Nothing ->
                        D.fail "not a timeline key"
            )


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
    | Hidden (List String)
    | Fresh (Maybe Freshness)
    | Data (Result String Loaded)


hostDecoder : D.Decoder FromHost
hostDecoder =
    D.oneOf
        [ D.field "width" D.int |> D.map Width
        , D.field "hidden" (D.list D.string) |> D.map Hidden
        , D.field "fresh" (D.nullable freshnessDecoder) |> D.map Fresh
        , D.field "data" dataDecoder |> D.map Data
        ]


freshnessDecoder : D.Decoder Freshness
freshnessDecoder =
    D.map2 Freshness (D.field "text" D.string) (D.field "problem" D.bool)


dataDecoder : D.Decoder (Result String Loaded)
dataDecoder =
    D.map4 (\food calendar checkIns loadRest -> loadRest food calendar checkIns)
        (D.field "food" (D.nullable Meals.inputDecoder))
        (D.oneOf [ D.field "calendar" (D.nullable Calendar.filesDecoder), D.succeed Nothing ])
        (D.oneOf [ D.field "checkIns" (D.nullable CheckIns.inputDecoder), D.succeed Nothing ])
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


load : Day -> Day -> Zone -> List ( String, String ) -> List Tag -> Maybe Location.Input -> String -> Maybe Screen.Input -> Maybe Meals.Input -> Maybe (List Calendar.Event) -> Maybe CheckIns.Input -> Result String Loaded
load day today zone months tags locationInput locationPath screenInput foodInput calendarEvents checkInInput =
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

                    sessions =
                        Sessions.fromRecords
                            { workouts = List.concatMap (Store.records Workout) files
                            , sessions = List.concatMap (Store.records Session) files
                            }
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
                , sessions =
                    if List.isEmpty sessions then
                        Nothing

                    else
                        Just
                            { near = List.filter (\s -> s.end > range.start && s.start < range.end) sessions
                            , today = List.filter (\s -> s.day == day) sessions
                            }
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
                , checkIns =
                    checkInInput
                        |> Maybe.map
                            (\input ->
                                { surveys = List.filter (\c -> c.time >= range.start && c.time < range.end) input.checkIns
                                , moods = List.filter (\m -> m.time >= range.start && m.time < range.end) input.moods
                                }
                            )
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
or isn't where the plugin looks doesn't fail silently. A problem: lines that
weren't understood, or no home to work out daylight from. Without any log it
isn't one, since not everyone keeps a location log.
-}
locationStatus : String -> Maybe Location.Input -> { text : String, problem : Bool }
locationStatus path input =
    case input of
        Nothing ->
            { text = "No location log at " ++ path ++ ".", problem = False }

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
            { text = "Location log: " ++ count (List.length events) "event" ++ last ++ "." ++ problems ++ daylight
            , problem = problems /= "" || daylight /= ""
            }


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

    -- The tracks this day has data for, top to bottom, with where they are.
    , rows : List TrackRow

    -- Unfolded and present.
    , shows : Track -> Bool
    , calendarTop : Float
    , calendarPlaced : List PlacedEvent
    , skyTop : Float
    , screenTop : Float
    , foodTop : Float
    , checkInTop : Float
    , sessionTop : Float
    , sessionsPlaced : List PlacedSession
    , activityTop : Float
    , locationTop : Float
    , stagesTop : Float
    , hrTop : Float
    , hrHeight : Float
    , axisTop : Float
    , height : Float
    , visible : Interval
    , placed : List Placed
    , x : Int -> Float
    , timeAt : Float -> Int
    }


type alias TrackRow =
    { track : Track
    , top : Float
    , height : Float
    , folded : Bool
    }


{-| The height of a folded track: just room for its label.
-}
foldedRow : Float
foldedRow =
    12


type alias PlacedSession =
    { session : Sessions.Session
    , lane : Int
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


{-| The heart-rate area; lower on a phone, where height is scarce.
-}
hrHeightFor : Bool -> Float
hrHeightFor touchDevice =
    if touchDevice then
        90

    else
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


{-| Tall enough to tell five steps of energy and mood apart.
-}
checkInRow : Float
checkInRow =
    20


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

        -- Optional tracks stack under the tags: Calendar, Place, Sky, Screen, Food, Check-in, Sessions, Activity.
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

        sessionsPlaced =
            loaded.sessions
                |> Maybe.map .near
                |> Maybe.withDefault []
                |> Timeline.lanes .start (\s -> max s.end (s.start + round ((labelWidth s.name + 8) / plotWidth * span)))
                |> List.map (\( s, lane ) -> { session = s, lane = lane })

        sessionLanes =
            sessionsPlaced |> List.map (\p -> p.lane + 1) |> List.maximum |> Maybe.withDefault 1

        hrHeight =
            hrHeightFor model.touchDevice

        present =
            [ ( CalendarTrack, loaded.calendar /= Nothing )
            , ( PlaceTrack, loaded.location /= Nothing )
            , ( SkyTrack, (loaded.location |> Maybe.map (.weather >> List.isEmpty >> not)) == Just True )
            , ( ScreenTrack, loaded.screen /= Nothing )
            , ( FoodTrack, loaded.food /= Nothing )
            , ( CheckInTrack, loaded.checkIns /= Nothing )
            , ( SessionTrack, loaded.sessions /= Nothing )
            , ( ActivityTrack, not (List.isEmpty loaded.activity) )
            , ( SleepTrack, True )
            , ( HeartTrack, True )
            ]
                |> List.filter Tuple.second
                |> List.map Tuple.first

        fullHeight track =
            case track of
                CalendarTrack ->
                    toFloat calendarLanes * calendarLane

                PlaceTrack ->
                    locationRow

                SkyTrack ->
                    skyRow

                ScreenTrack ->
                    locationRow

                FoodTrack ->
                    foodRow

                CheckInTrack ->
                    checkInRow

                SessionTrack ->
                    toFloat sessionLanes * calendarLane

                ActivityTrack ->
                    activityRow

                SleepTrack ->
                    toFloat (List.length Timeline.stages) * stageRow

                HeartTrack ->
                    hrHeight

        -- The small tracks sit close together; sleep and heart rate get more air.
        spaceBefore track =
            case track of
                SleepTrack ->
                    gap

                HeartTrack ->
                    gap

                _ ->
                    4

        ( rowsReversed, bottom ) =
            List.foldl
                (\track ( acc, y ) ->
                    let
                        folded =
                            List.member (trackKey track) model.hidden

                        top =
                            y + spaceBefore track

                        height =
                            if folded then
                                foldedRow

                            else
                                fullHeight track
                    in
                    ( { track = track, top = top, height = height, folded = folded } :: acc, top + height )
                )
                ( [], afterTags )
                present

        rows =
            List.reverse rowsReversed

        topOf track =
            rows |> List.filter (\r -> r.track == track) |> List.head |> Maybe.map .top |> Maybe.withDefault 0

        shows track =
            List.any (\r -> r.track == track && not r.folded) rows

        axisTop =
            bottom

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
    , rows = rows
    , shows = shows
    , calendarTop = topOf CalendarTrack
    , calendarPlaced = calendarPlaced
    , skyTop = topOf SkyTrack
    , screenTop = topOf ScreenTrack
    , foodTop = topOf FoodTrack
    , checkInTop = topOf CheckInTrack
    , sessionTop = topOf SessionTrack
    , sessionsPlaced = sessionsPlaced
    , activityTop = topOf ActivityTrack
    , locationTop = topOf PlaceTrack
    , stagesTop = topOf SleepTrack
    , hrTop = topOf HeartTrack
    , hrHeight = hrHeight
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
    -- Focusable, so the keys work once you click into the timeline. The bar and the
    -- body are always there: the host measures the body's width for the chart.
    div
        [ classList [ ( "dg-view atlas-timeline", True ), ( "is-controls-open", model.controlsOpen ) ]
        , attribute "tabindex" "0"
        , Html.Events.custom "keydown" keyDecoder
        ]
        (case model.loaded of
            Just loaded ->
                [ viewBar model loaded
                , div [ class "atlas-body" ]
                    [ problemLine model
                    , numbers model loaded
                    , freshnessLine model
                    , allDay loaded
                    , readout model (layoutFor model loaded) loaded
                    , chart model loaded

                    -- A log that's there but not understood is worth a line on every day.
                    , if loaded.locationStatus.problem then
                        div [ class "atlas-chart-hint atlas-chart-problem" ] [ text loaded.locationStatus.text ]

                      else
                        text ""
                    , table model (layoutFor model loaded) loaded
                    , if model.touchDevice then
                        text ""

                      else
                        div [ class "atlas-chart-hint" ]
                            [ text "Scroll to move through time, ⌘- or Ctrl-scroll (or pinch) to zoom. Drag across the chart to tag a span, click to tag a moment, click a tag to edit it, a track's name to fold it. Keys: ← → move, [ ] day, + − 0 zoom, T today, N new tag." ]
                    ]
                ]

            Nothing ->
                [ div [] []
                , div [ class "atlas-body" ] [ problemLine model ]
                ]
        )


problemLine : Model -> Html Msg
problemLine model =
    case model.problem of
        Just p ->
            div [ class "atlas-problem" ] [ text p ]

        Nothing ->
            text ""


freshnessLine : Model -> Html Msg
freshnessLine model =
    case model.freshness of
        Just { text, problem } ->
            div [ class "atlas-freshness", classList [ ( "atlas-freshness-problem", problem ) ] ] [ Html.text text ]

        Nothing ->
            Html.text ""


{-| The view's one bar: the day with its arrows, Today, the zoom and Add tag. On a
phone Today, the zoom and how to use the chart are under More (styles.css). Sync and
the sleep report are actions in the view's own header (src/ui/timelineView.ts).
-}
viewBar : Model -> Loaded -> Html Msg
viewBar model loaded =
    div [ class "dg-toolbar dg-one-bar" ]
        [ button [ class "atlas-step", onClick (Navigate (Day.add -1 loaded.day)) ] (Ui.iconLabel "‹" "Previous day")
        , datePicker loaded.day
        , button [ class "atlas-step", onClick (Navigate (Day.add 1 loaded.day)) ] (Ui.iconLabel "›" "Next day")
        , button [ class "atlas-today", onClick Today ] [ text "Today" ]
        , zoomControl model loaded
        , button [ class "mod-cta dg-bar-end", onClick AddTag ]
            [ span [ class "atlas-add-sign", attribute "aria-hidden" "true" ] [ text "+" ]
            , span [ class "atlas-add-words" ] [ text "Add tag" ]
            ]
        , if model.touchDevice then
            Ui.moreToggle { open = model.controlsOpen, active = 0 } ToggleControls

          else
            text ""
        , if model.touchDevice then
            div [ class "dg-more-controls" ]
                [ div [ class "dg-shortcut-hint" ]
                    [ text "Swipe sideways to move through time, pinch to zoom, tap to see the values. Press and hold to tag a moment, hold and drag to tag a span. Tap a tag to edit it, a track's name to fold it." ]
                ]

          else
            text ""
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
        , Ui.labelled "Go to a day"
            (input
                [ type_ "date"
                , value (Day.toString day)
                , on "change" picked
                ]
                []
            )
        ]


{-| The night's and the day's numbers in small boxes: the main ones, or all of them.
What the day has no value for is left out; with all of them shown, the line below says
why where it's known.
-}
numbers : Model -> Loaded -> Html Msg
numbers model loaded =
    let
        shown =
            (if model.tilesOpen then
                nightNumbers loaded.night ++ dayNumbers loaded

             else
                mainNumbers loaded
            )
                |> List.filterMap (\( label, value ) -> Maybe.map (Tuple.pair label) value)

        tile ( label, value ) =
            div [ class "atlas-tile" ]
                [ div [ class "atlas-tile-value" ] [ text value ]
                , div [ class "atlas-tile-label" ] [ text label ]
                ]

        note =
            "Night before and this day"
                :: (if model.tilesOpen then
                        incomplete loaded
                            ++ (if loaded.locationStatus.problem then
                                    []

                                else
                                    [ loaded.locationStatus.text ]
                               )

                    else
                        []
                   )
    in
    div [ class "atlas-numbers" ]
        [ if List.isEmpty shown then
            text ""

          else
            div [ class "atlas-tiles" ] (List.map tile shown)
        , div [ class "atlas-tiles-foot" ]
            [ span [ class "atlas-tiles-note" ]
                [ text
                    (if List.isEmpty shown then
                        "No numbers for this day yet"

                     else
                        String.join " · " (List.filter ((/=) "") note)
                    )
                ]
            , button
                [ class "atlas-tiles-toggle"
                , Ui.flat
                , attribute "aria-expanded" (Ui.boolAttribute model.tilesOpen)
                , onClick ToggleTiles
                ]
                [ text
                    (if model.tilesOpen then
                        "Fewer numbers ▴"

                     else
                        "All numbers ▾"
                    )
                ]
            ]
        ]


minutesText : Maybe Int -> Maybe String
minutesText =
    Maybe.map (toFloat >> Numbers.duration)


withUnit : String -> Maybe Int -> Maybe String
withUnit unit =
    Maybe.map (\v -> String.fromInt v ++ unit)


mainNumbers : Loaded -> List ( String, Maybe String )
mainNumbers loaded =
    [ ( "Sleep score", withUnit "" loaded.night.sleepScore )
    , ( "Readiness", withUnit "" loaded.night.readiness )
    , ( "HRV", withUnit " ms" loaded.night.hrv )
    , ( "Total sleep", minutesText loaded.night.totalSleep )
    , ( "Outside", loaded.location |> Maybe.andThen .exposure |> Maybe.map .outside |> minutesText )
    , ( "Mac screen", loaded.screen |> Maybe.andThen (.stats >> .total) |> minutesText )
    , ( "Eaten", loaded.food |> Maybe.andThen (.stats >> .kcal) |> Maybe.map (\k -> String.fromInt (round k) ++ " kcal") )
    ]


longDate : Day -> String
longDate day =
    Zone.weekdayName day ++ ", " ++ Kit.Date.display (Day.toString day)


nightNumbers : NightMetrics -> List ( String, Maybe String )
nightNumbers n =
    [ ( "Sleep score", withUnit "" n.sleepScore )
    , ( "Readiness", withUnit "" n.readiness )
    , ( "HRV", withUnit " ms" n.hrv )
    , ( "Lowest HR", withUnit " bpm" n.lowestHr )
    , ( "Total sleep", minutesText n.totalSleep )
    , ( "Deep sleep", minutesText n.deepSleep )
    ]


{-| The day's time outside, when the location log is set up, its screen time and food.
-}
dayNumbers : Loaded -> List ( String, Maybe String )
dayNumbers loaded =
    let
        clock =
            Maybe.map (Tags.clockFromMinutes >> Tags.clockToString)

        exposure =
            loaded.location |> Maybe.andThen .exposure
    in
    [ ( "Workout", sessionMinutes Sessions.Workout loaded )
    , ( "Meditation", sessionMinutes Sessions.Mindful loaded )
    , ( "Outside", exposure |> Maybe.map .outside |> minutesText )
    , ( "Daylight outside", exposure |> Maybe.andThen .daylightOutside |> minutesText )
    , ( "First daylight", exposure |> Maybe.andThen .firstDaylightOutside |> clock )
    , ( "Outdoor light", exposure |> Maybe.andThen .outdoorLight |> Maybe.map (\l -> fixed 1 l ++ " klx·h") )
    , ( "Mac screen", loaded.screen |> Maybe.andThen (.stats >> .total) |> minutesText )
    , ( "Screen after 21:00", loaded.screen |> Maybe.andThen (.stats >> .after21) |> minutesText )
    , ( "Screen before bed", loaded.screen |> Maybe.andThen (.stats >> .beforeBed) |> minutesText )
    , ( "Eaten", loaded.food |> Maybe.andThen (.stats >> .kcal) |> Maybe.map (\k -> String.fromInt (round k) ++ " kcal") )
    , ( "Last meal", loaded.food |> Maybe.andThen (.stats >> .lastMeal) |> clock )
    , ( "Last caffeine", loaded.food |> Maybe.andThen (.stats >> .lastCaffeine) |> clock )
    ]


sessionMinutes : Sessions.Kind -> Loaded -> Maybe String
sessionMinutes kind loaded =
    loaded.sessions |> Maybe.andThen (.today >> Sessions.minutes kind) |> minutesText


{-| Why some of the day's numbers are missing.
-}
incomplete : Loaded -> List String
incomplete loaded =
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

        -- A folded track's marks are left out.
        when track marks =
            if layout.shows track then
                marks

            else
                []
    in
    div
        [ class "atlas-chart"
        , style "height" (pixels layout.height)
        , preventDefaultOn "wheel" wheelDecoder

        -- Obsidian's phone app opens a sidebar on a sideways swipe, which it reads
        -- from touch events bubbling up to it; a swipe on the chart pans the chart.
        , stopPropagationOn "touchstart" (D.succeed ( NoOp, True ))
        , stopPropagationOn "touchmove" (D.succeed ( NoOp, True ))
        , stopPropagationOn "touchend" (D.succeed ( NoOp, True ))
        ]
        ([ Svg.svg
            [ SA.width (String.fromFloat layout.width)
            , SA.height (String.fromFloat layout.height)
            , SA.class "atlas-svg"

            -- A group, not an image: the track labels in it are buttons.
            , attribute "role" "group"
            ]
            (grid layout loaded
                ++ trackLabels layout
                ++ when HeartTrack (heartRateAxis layout loaded)
                ++ [ plotArea layout
                        (nightMarks layout loaded
                            ++ when CalendarTrack (calendarMarks layout)
                            ++ when PlaceTrack (locationMarks layout loaded)
                            ++ skyMarks layout loaded
                            ++ when ScreenTrack (screenMarks layout loaded)
                            ++ when FoodTrack (foodMarks layout loaded)
                            ++ when CheckInTrack (checkInMarks layout loaded)
                            ++ when SessionTrack (sessionMarks layout)
                            ++ when ActivityTrack (activityMarks layout loaded)
                            ++ when SleepTrack (stageMarks layout loaded)
                            ++ when HeartTrack (heartRateMarks layout loaded)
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
zoomControl : Model -> Loaded -> Html Msg
zoomControl model loaded =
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
                [ classList [ ( "is-on", active ) ]
                , attribute "aria-pressed" (Ui.boolAttribute active)
                , onClick (ZoomTo steplength)
                ]
                [ text label ]
    in
    div [ class "atlas-segments atlas-zoom", attribute "role" "group", attribute "aria-labelledby" "atlas-zoom-name" ]
        (span [ Html.Attributes.id "atlas-zoom-name", class "dg-sr-only" ] [ text "Zoom" ] :: List.map step zoomSteps)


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
    if not (layout.shows SkyTrack) then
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


{-| Workouts and sessions like calendar events, coloured by what they are.
-}
sessionMarks : Layout -> List (Svg Msg)
sessionMarks layout =
    layout.sessionsPlaced
        |> List.concatMap
            (\{ session, lane } ->
                let
                    x1 =
                        layout.x session.start

                    y =
                        layout.sessionTop + toFloat lane * calendarLane
                in
                if session.end < layout.visible.start || session.start > layout.visible.end then
                    []

                else
                    [ Svg.rect
                        [ SA.x (String.fromFloat x1)
                        , SA.y (String.fromFloat (y + 1))
                        , SA.width (String.fromFloat (max 2 (layout.x session.end - x1)))
                        , SA.height (String.fromFloat (calendarLane - 2))
                        , SA.rx "3"
                        , SA.class ("atlas-calendar " ++ sessionColor session)
                        ]
                        []
                    , Svg.text_
                        [ SA.x (String.fromFloat (max x1 layout.plotLeft + 4))
                        , SA.y (String.fromFloat (y + calendarLane - 5))
                        , SA.class "atlas-calendar-label"
                        ]
                        [ Svg.text session.name ]
                    ]
            )


sessionColor : Sessions.Session -> String
sessionColor session =
    case session.kind of
        Sessions.Workout ->
            "atlas-session-workout"

        Sessions.Mindful ->
            "atlas-session-mindful"

        Sessions.Resting ->
            "atlas-session-resting"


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


{-| Each check-in as a bar as tall as its energy (1–5) and a dot at the height of its mood, as far
as they were answered; one with neither, such as feelings alone, as a ring.
-}
checkInMarks : Layout -> Loaded -> List (Svg Msg)
checkInMarks layout loaded =
    let
        moodDot x mood =
            Svg.circle
                [ SA.cx (String.fromFloat x)
                , SA.cy (String.fromFloat (layout.checkInTop + 3 + toFloat (5 - mood) / 4 * (checkInRow - 6)))
                , SA.r "2.5"
                , SA.class "atlas-checkin-mood"
                ]
                []

        mark c =
            let
                x =
                    layout.x c.time

                energyBar energy =
                    let
                        barHeight =
                            toFloat energy / 5 * checkInRow
                    in
                    Svg.rect
                        [ SA.x (String.fromFloat (x - 2))
                        , SA.y (String.fromFloat (layout.checkInTop + checkInRow - barHeight))
                        , SA.width "4"
                        , SA.height (String.fromFloat barHeight)
                        , SA.rx "1"
                        , SA.class "atlas-checkin-energy"
                        ]
                        []
            in
            case ( c.energy, c.mood ) of
                ( Just energy, Just mood ) ->
                    [ energyBar energy, moodDot (x + 5) mood ]

                ( Just energy, Nothing ) ->
                    [ energyBar energy ]

                ( Nothing, Just mood ) ->
                    [ moodDot x mood ]

                ( Nothing, Nothing ) ->
                    [ Svg.circle
                        [ SA.cx (String.fromFloat x)
                        , SA.cy (String.fromFloat (layout.checkInTop + checkInRow / 2))
                        , SA.r "2.5"
                        , SA.class "atlas-checkin-other"
                        ]
                        []
                    ]
    in
    case loaded.checkIns of
        Just { surveys, moods } ->
            List.concatMap mark surveys ++ List.map (\m -> moodDot (layout.x m.time) m.mood) moods

        Nothing ->
            []


{-| What the readout says about each check-in and each mood check-in: its time, its values and
what goes with them.
-}
checkInReadouts : Loaded -> List { time : Int, key : String, values : String, label : String }
checkInReadouts loaded =
    let
        survey c =
            { time = c.time, key = "atlas-key-checkin", values = checkInValues c, label = checkInLabel c }

        mood m =
            { time = m.time
            , key = "atlas-key-mood"
            , values = "Mood " ++ String.fromInt m.mood ++ " of 5"
            , label =
                case List.filter (not << String.isEmpty) [ Moods.describe m.feelings, m.note ] of
                    [] ->
                        "Mood check-in"

                    parts ->
                        String.join " · " parts
            }
    in
    case loaded.checkIns of
        Just { surveys, moods } ->
            List.map survey surveys ++ List.map mood moods

        Nothing ->
            []


checkInValues : CheckIn -> String
checkInValues c =
    let
        said name =
            Maybe.map (\value -> name ++ " " ++ String.fromInt value)
    in
    case List.filterMap identity [ said "energy" c.energy, said "tired" c.tiredness, said "mood" c.mood, said "stress" c.stress ] of
        [] ->
            "Check-in"

        values ->
            Moods.capitalize (String.join " · " values)


{-| The feelings, the note, the body's state and what was chosen next, as far as there are any.
-}
checkInLabel : CheckIn -> String
checkInLabel c =
    let
        body =
            [ ( c.hungry, "hungry" ), ( c.thirsty, "thirsty" ), ( c.restless, "restless" ) ]
                |> List.filter Tuple.first
                |> List.map Tuple.second
    in
    [ if List.isEmpty c.feelings then
        Nothing

      else
        Just (Moods.describe c.feelings)
    , if String.isEmpty (String.trim c.note) then
        Nothing

      else
        Just (String.trim c.note)
    , if List.isEmpty body then
        Nothing

      else
        Just (String.join ", " body)
    , Maybe.map (\title -> "chose " ++ title) c.chosen
    ]
        |> List.filterMap identity
        |> (\parts ->
                if List.isEmpty parts then
                    "Check-in"

                else
                    String.join " · " parts
           )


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


{-| The labels left of the plot. Clicking a track's label folds it to a thin
row, and clicking it again unfolds it; a folded track shows a dotted line.
-}
trackLabels : Layout -> List (Svg Msg)
trackLabels layout =
    let
        label y t =
            Svg.text_ [ SA.x "0", SA.y (String.fromFloat y), SA.class "atlas-track-label" ] [ Svg.text t ]

        toggle row y t =
            Svg.text_
                [ SA.x "0"
                , SA.y (String.fromFloat y)
                , SA.class
                    (if row.folded then
                        "atlas-track-label atlas-track-toggle is-folded"

                     else
                        "atlas-track-label atlas-track-toggle"
                    )
                , attribute "role" "button"
                , attribute "tabindex" "0"
                , attribute "aria-expanded"
                    (if row.folded then
                        "false"

                     else
                        "true"
                    )
                , Svg.Events.onClick (ToggleTrack row.track)
                , on "keydown"
                    (D.field "key" D.string
                        |> D.andThen
                            (\k ->
                                if k == "Enter" || k == " " then
                                    D.succeed (ToggleTrack row.track)

                                else
                                    D.fail "other key"
                            )
                    )
                ]
                [ Svg.text t ]

        -- Where each track's label sits, from its top.
        offset track =
            case track of
                CalendarTrack ->
                    13

                PlaceTrack ->
                    10

                SkyTrack ->
                    14

                ScreenTrack ->
                    10

                FoodTrack ->
                    13

                CheckInTrack ->
                    14

                SessionTrack ->
                    13

                ActivityTrack ->
                    18

                SleepTrack ->
                    11

                HeartTrack ->
                    11

        rowLabels row =
            if row.folded then
                [ toggle row (row.top + 10) (trackName row.track)
                , Svg.line
                    [ SA.x1 (String.fromFloat layout.plotLeft)
                    , SA.x2 (String.fromFloat (layout.plotLeft + layout.plotWidth))
                    , SA.y1 (String.fromFloat (row.top + foldedRow / 2))
                    , SA.y2 (String.fromFloat (row.top + foldedRow / 2))
                    , SA.class "atlas-track-folded"
                    ]
                    []
                ]

            else if row.track == SleepTrack then
                List.indexedMap (\i stage -> toggle row (row.top + toFloat i * stageRow + 11) (Timeline.stageLabel stage)) Timeline.stages

            else
                [ toggle row (row.top + offset row.track) (trackName row.track) ]
    in
    label (layout.laneHeight / 2 + 4) "Tags"
        :: List.concatMap rowLabels layout.rows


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
    { y = \bpm -> layout.hrTop + layout.hrHeight - (bpm - toFloat scale.min) / toFloat (scale.max - scale.min) * layout.hrHeight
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
        [ Svg.text_ [ SA.x (String.fromFloat (layout.plotLeft + 4)), SA.y (String.fromFloat (layout.hrTop + layout.hrHeight / 2)), SA.class "atlas-empty" ]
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
                    , attribute "aria-hidden" "true"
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
        , onClick (EditTag placed.tag)
        ]
        (mark :: Ui.srOnly description :: labels)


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
                    div [ class "atlas-readout-row" ]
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
                                :: when HeartTrack
                                    [ row "atlas-key-hr"
                                        (Timeline.nearest loaded.points time |> Maybe.map (\p -> String.fromInt p.bpm ++ " bpm") |> Maybe.withDefault "–")
                                        "Heart rate"
                                    ]
                                ++ when PlaceTrack
                                    (loaded.location
                                        |> Maybe.map .spans
                                        |> Maybe.withDefault []
                                        |> List.filter (\s -> s.start <= time && time < s.end)
                                        |> List.map (\s -> row (placeKey s.place) (Location.placeLabel s.place) "Location")
                                    )
                                ++ when SkyTrack
                                    (loaded.location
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
                                ++ when ScreenTrack
                                    (loaded.screen
                                        |> Maybe.map .sessions
                                        |> Maybe.withDefault []
                                        |> List.filter (\s -> s.start <= time && time < s.end)
                                        |> List.take 1
                                        |> List.map (\_ -> row "atlas-key-screen" "On" "Mac screen")
                                    )
                                ++ when FoodTrack
                                    (loaded.food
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
                                ++ when CheckInTrack
                                    (checkInReadouts loaded
                                        |> List.filter (\c -> abs (layout.x c.time - layout.x time) <= 8)
                                        |> List.sortBy (\c -> abs (c.time - time))
                                        |> List.take 1
                                        |> List.map (\c -> row c.key c.values c.label)
                                    )
                                ++ when SessionTrack
                                    (layout.sessionsPlaced
                                        |> List.map .session
                                        |> List.filter (\s -> s.start <= time && time < s.end)
                                        |> List.map
                                            (\s ->
                                                row ("atlas-key-tag " ++ sessionColor s)
                                                    s.name
                                                    ([ clockAt loaded.zone s.start ++ "–" ++ clockAt loaded.zone s.end, s.detail ]
                                                        |> List.filter ((/=) "")
                                                        |> String.join " · "
                                                    )
                                            )
                                    )
                                ++ when ActivityTrack
                                    (Activity.slotAt loaded.activity time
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
                                ++ when SleepTrack
                                    (loaded.segments
                                        |> List.filter (\s -> s.start <= time && time < s.end)
                                        |> List.map (\s -> row (stageClass s.stage |> String.replace "atlas-stage " "atlas-key-stage ") (Timeline.stageLabel s.stage) "Sleep stage")
                                    )
                                ++ (layout.placed
                                        |> List.filter (\p -> p.start <= time && time < Maybe.withDefault (p.start + 15 * 60000) p.end)
                                        |> List.map (\p -> row ("atlas-key-tag " ++ tagColor p.tag.tagType) p.tag.tagType (Tags.formatSpan p.tag.span))
                                   )
                                ++ when CalendarTrack
                                    (layout.calendarPlaced
                                        |> List.filter (\p -> p.start <= time && time < p.end)
                                        |> List.map
                                            (\p ->
                                                row ("atlas-key-tag " ++ calendarColor p.event)
                                                    p.event.title
                                                    (clockAt loaded.zone p.start ++ "–" ++ clockAt loaded.zone p.end ++ " · " ++ p.event.calendar)
                                            )
                                    )

                -- Folded tracks stay out of the readout too.
                when track rows =
                    if layout.shows track then
                        rows

                    else
                        []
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
table : Model -> Layout -> Loaded -> Html Msg
table model layout loaded =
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

        onlyWithSessions list =
            if loaded.sessions == Nothing then
                []

            else
                list

        hourSessions start =
            layout.sessionsPlaced
                |> List.map .session
                |> List.filter (\s -> s.end > start && s.start < start + 3600000)
                |> List.map .name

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

        minutesIf n =
            if n > 0 then
                String.fromInt n ++ "m"

            else
                ""

        kcalIf n =
            if n > 0 then
                String.fromInt n ++ " kcal"

            else
                ""

        sleep r =
            r.stageMinutes |> List.map (\( s, m ) -> Timeline.stageLabel s ++ " " ++ String.fromInt m ++ "m") |> String.join ", "

        rows =
            Timeline.hourRows hours loaded.points loaded.segments layout.placed outside
                -- Hours without anything to show are left out.
                |> List.filter
                    (\r ->
                        r.avgHr
                            /= Nothing
                            || not (List.isEmpty r.stageMinutes)
                            || not (List.isEmpty r.tagTypes)
                            || not (List.isEmpty (hourEvents r.start))
                            || not (List.isEmpty (hourSessions r.start))
                            || r.outsideMinutes
                            > 0
                            || hourMet r.start
                            /= Nothing
                            || hourScreen r.start
                            > 0
                            || hourKcal r.start
                            > 0
                    )

        -- The hour under the crosshair.
        current r =
            case model.hover of
                Just h ->
                    let
                        t =
                            layout.timeAt h
                    in
                    r.start <= t && t < r.start + 3600000

                Nothing ->
                    False

        currentClass r =
            if current r then
                class "is-current"

            else
                class ""

        asTable =
            Html.table []
                [ Html.thead [] [ Html.tr [] (List.map (\h -> Html.th [] [ text h ]) ([ "Hour", "Avg HR", "Min HR", "Max HR", "Avg MET", "Sleep", "Tags" ] ++ onlyWithCalendar [ "Calendar" ] ++ onlyWithSessions [ "Sessions" ] ++ onlyWithLocation [ "Outside" ] ++ onlyWithScreen [ "Screen" ] ++ onlyWithFood [ "Food" ])) ]
                , Html.tbody []
                    (List.map
                        (\r ->
                            Html.tr [ currentClass r ]
                                ([ cell (hourLabel r.start)
                                 , cell (maybeInt r.avgHr)
                                 , cell (maybeInt r.minHr)
                                 , cell (maybeInt r.maxHr)
                                 , cell (hourMet r.start |> Maybe.map (fixed 1) |> Maybe.withDefault "–")
                                 , cell (sleep r)
                                 , cell (String.join ", " r.tagTypes)
                                 ]
                                    ++ onlyWithCalendar [ cell (String.join ", " (hourEvents r.start)) ]
                                    ++ onlyWithSessions [ cell (String.join ", " (hourSessions r.start)) ]
                                    ++ onlyWithLocation [ cell (minutesIf r.outsideMinutes) ]
                                    ++ onlyWithScreen [ cell (minutesIf (hourScreen r.start)) ]
                                    ++ onlyWithFood [ cell (kcalIf (hourKcal r.start)) ]
                                )
                        )
                        rows
                    )
                ]

        -- On a phone: one line per hour with only what that hour has.
        asList =
            Html.ul [ class "atlas-hour-list" ]
                (List.map
                    (\r ->
                        let
                            facts =
                                List.filter ((/=) "")
                                    [ case ( r.avgHr, r.minHr, r.maxHr ) of
                                        ( Just avg, Just low, Just high ) ->
                                            "HR " ++ String.fromInt avg ++ " (" ++ String.fromInt low ++ "–" ++ String.fromInt high ++ ")"

                                        ( Just avg, _, _ ) ->
                                            "HR " ++ String.fromInt avg

                                        _ ->
                                            ""
                                    , hourMet r.start |> Maybe.map (\m -> fixed 1 m ++ " MET") |> Maybe.withDefault ""
                                    , sleep r
                                    , String.join ", " r.tagTypes
                                    , String.join ", " (hourEvents r.start)
                                    , String.join ", " (hourSessions r.start)
                                    , minutesIf r.outsideMinutes |> appendIfAny " outside"
                                    , minutesIf (hourScreen r.start) |> appendIfAny " screen"
                                    , kcalIf (hourKcal r.start)
                                    ]
                        in
                        Html.li [ currentClass r ]
                            [ span [ class "atlas-hour-list-hour" ] [ text (hourLabel r.start) ]
                            , span [] [ text (String.join " · " facts) ]
                            ]
                    )
                    rows
                )
    in
    div [ class "atlas-table" ]
        (button
            [ class "atlas-table-toggle"
            , attribute "aria-expanded"
                (if model.tableOpen then
                    "true"

                 else
                    "false"
                )
            , onClick ToggleTable
            ]
            [ text
                (if model.tableOpen then
                    "Per hour ▾"

                 else
                    "Per hour ▸"
                )
            ]
            :: (if not model.tableOpen then
                    []

                else if model.touchDevice then
                    [ asList ]

                else
                    [ asTable ]
               )
        )


appendIfAny : String -> String -> String
appendIfAny suffix s =
    if s == "" then
        ""

    else
        s ++ suffix
