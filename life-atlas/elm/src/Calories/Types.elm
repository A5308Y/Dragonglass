module Calories.Types exposing (..)

{-| The calorie log view, ported from the Lamdera app (calories). The model
keeps the Lamdera frontend's field names so the views carried over unchanged;
what the backend used to do is now `Calories.Log` in the plugin's core, and the
view talks to it through the host.
-}

import Calories.CalendarDate exposing (Date)
import Calories.Catalog exposing (Catalog)
import Calories.DateMap exposing (DateMap)
import Calories.Measurements exposing (ActiveCalories, BodyWeight)


{-| A logged portion on a given day. The food is stored by name, so the food
list can change without touching the log.

`enteredOn` and `enteredAtMinute` are the local date and minute of day when the
entry was logged; both are missing on some entries from the Lamdera app.

`kcal` and `manual` come from the food's row in the foods file; `kcal` is
`Nothing` for a food that isn't (or is no longer) in it.

-}
type alias Entry =
    { id : EntryId
    , date : Date
    , food : String
    , grams : Int
    , enteredOn : Maybe Date
    , enteredAtMinute : Maybe Int
    , kcal : Maybe Float
    , manual : Bool
    }


{-| Random, so two devices logging at the same time cannot pick the same one.
-}
type EntryId
    = EntryId String


{-| An entry before the core has given it an id.
-}
type alias EntryDraft =
    { date : Date
    , food : String
    , grams : Int
    , enteredOn : Date
    , enteredAtMinute : Maybe Int
    }


{-| Everything recorded about one day: what went in, and what was burned on top
of resting metabolism.

Active calories are Oura's figure for the day when the vault has one
(`activeFromOura`), otherwise the value entered by hand.

-}
type alias Day =
    { entries : List Entry
    , activeCalories : Maybe ActiveCalories
    , activeFromOura : Bool
    , bodyWeight : Maybe BodyWeight
    , comment : String
    }


type Page
    = EntryPage
    | AnalysisPage


type alias Model =
    { page : Page
    , foodInput : String
    , gramsInput : String
    , highlighted : Int
    , suggestionsOpen : Bool
    , presetInput : String
    , presetMultiplier : Int
    , presetHighlighted : Int
    , presetSuggestionsOpen : Bool

    -- `Nothing` means "not being edited", and the field then shows whatever the
    -- viewed day holds. Only once the user types does the model carry the text,
    -- which is what keeps a day arriving from the vault from overwriting an
    -- edit in progress — and keeps the field following the day otherwise.
    , activeInput : Maybe String
    , weightInput : Maybe String
    , commentInput : Maybe String

    -- Submission keeps the edited text in place until the saved day comes back,
    -- avoiding a momentary jump back to the previous value.
    , activeSaving : Bool
    , weightSaving : Bool
    , commentSaving : Bool

    -- Every day of the log, plus an empty day for each date in the analysis
    -- window, so a missing date means "not loaded yet".
    , days : DateMap Day

    -- Nothing until the time task resolves, just after init.
    , today : Maybe Date

    -- Days relative to `today`, never above 0. Storing an offset rather than an
    -- absolute date keeps the view pinned to "today" across midnight.
    , dayOffset : Int

    -- The chart column under the pointer, as a day offset.
    , hoveredOffset : Maybe Int
    , analysisRange : AnalysisRange

    -- What the host last sent, kept to rebuild `days` when today changes.
    , source : Source
    , catalog : Catalog
    , error : Maybe String
    }


{-| The log as days, and Oura's active calories by date.
-}
type alias Source =
    { days : List ( Date, StoredDay )
    , ouraActive : List ( Date, Int )
    }


{-| A day as stored, before Oura's figures are folded in.
-}
type alias StoredDay =
    { entries : List Entry
    , activeCalories : Maybe ActiveCalories
    , bodyWeight : Maybe BodyWeight
    , comment : String
    }


type AnalysisRange
    = RecentThirtyDays
    | SixMonthWeight


type Msg
    = PageSelected Page
    | TodayReceived Date
    | TodayCheckRequested
    | LogReceived (List ( Date, StoredDay ))
    | OuraReceived (List ( Date, Int ))
    | CatalogReceived Catalog
    | HostMessageInvalid String
    | SaveFailed String
    | DayShifted Int
    | DayPicked Int
    | DayHovered (Maybe Int)
    | AnalysisRangeSelected AnalysisRange
    | TodayViewed
    | FoodInputChanged String
    | GramsInputChanged String
    | GramsOperatorInserted String
    | SuggestionsOpened
    | SuggestionsClosed
    | HighlightMoved Int
    | SuggestionPicked String
    | HighlightedPicked
    | FormSubmitted
    | EntryStamped String Int Date Int
    | PresetInputChanged String
    | PresetSuggestionsOpened
    | PresetSuggestionsClosed
    | PresetHighlightMoved Int
    | PresetSuggestionPicked String
    | PresetHighlightedPicked
    | PresetSubmitted
    | PresetMultiplierChanged Int
    | PresetPicked String Int
    | PresetStamped String Int Date Int
    | ActiveInputChanged String
    | ActiveSubmitted
    | ActiveStamped (Maybe ActiveCalories) Date
    | WeightInputChanged String
    | WeightSubmitted
    | WeightStamped (Maybe BodyWeight) Date
    | CommentInputChanged String
    | CommentSubmitted
    | CommentStamped String Date
    | EntryDeleteRequested EntryId
    | NoOp
