port module CaloriesView exposing (main)

{-| The calorie log, hosted in an Obsidian view (src/ui/caloriesView.ts).

Ported from the Lamdera app's frontend. Where it used to send messages to its
backend, it now asks the host to edit the log file; the host answers by sending
the whole log again, which is also how edits from another device arrive.

In: `{ log }` (as `Calories.Log.encode` writes it), `{ months }` (Oura month
files, for the active calories), `{ catalog: { foods, presets } }` (each a
`{ path, text }` of the foods and presets notes) or `{ error }` (a failed save).
Out: `{ add: [draft] }`, `{ remove: id }` or `{ set: { day, field, value } }`.

-}

import Atlas.Day as Day
import Atlas.Store as Store
import Atlas.Tags as Tags
import Browser
import Browser.Dom
import Browser.Events
import Calories.Analysis as Analysis
import Calories.CalendarDate as CalendarDate exposing (Date)
import Calories.Catalog as Catalog exposing (Catalog)
import Calories.DateMap as DateMap exposing (DateMap)
import Calories.Entry as Entry
    exposing
        ( appendGramsOperator
        , foodInputId
        , gramsInputId
        , highlightedSuggestion
        , parseActive
        , parseWeight
        , suggestions
        , validEnteredAtMinute
        , validate
        , viewedDate
        )
import Calories.Log as Log
import Calories.Measurements as Measurements
import Calories.Svg as Svg
import Calories.Types exposing (..)
import Dict
import Html exposing (Html)
import Html.Attributes as Attr
import Html.Events as Events
import Json.Decode as D
import Json.Encode as E
import Task
import Time


port caloriesIn : (D.Value -> msg) -> Sub msg


port caloriesOut : E.Value -> Cmd msg


main : Program () Model Msg
main =
    Browser.element
        { init = \_ -> init
        , update = update
        , subscriptions = subscriptions
        , view = view
        }


subscriptions : Model -> Sub Msg
subscriptions _ =
    Sub.batch
        [ caloriesIn fromHost
        , Time.every (60 * 1000) (\_ -> TodayCheckRequested)
        , Browser.Events.onVisibilityChange (\_ -> TodayCheckRequested)
        ]


init : ( Model, Cmd Msg )
init =
    ( { page = EntryPage
      , foodInput = ""
      , gramsInput = ""
      , highlighted = 0
      , suggestionsOpen = False
      , presetInput = ""
      , presetMultiplier = 1
      , presetHighlighted = 0
      , presetSuggestionsOpen = False
      , activeInput = Nothing
      , weightInput = Nothing
      , commentInput = Nothing
      , activeSaving = False
      , weightSaving = False
      , commentSaving = False
      , days = DateMap.empty
      , today = Nothing
      , dayOffset = 0
      , hoveredOffset = Nothing
      , analysisRange = RecentThirtyDays
      , source = { days = [], ouraActive = [] }
      , catalog = Catalog.empty
      , error = Nothing
      }
    , Task.perform TodayReceived CalendarDate.today
    )



-- FROM THE HOST


fromHost : D.Value -> Msg
fromHost value =
    case D.decodeValue hostDecoder value of
        Ok msg ->
            msg

        Err err ->
            HostMessageInvalid (D.errorToString err)


hostDecoder : D.Decoder Msg
hostDecoder =
    D.oneOf
        [ D.field "log" Log.decoder |> D.map (logDays >> LogReceived)
        , D.field "months" (D.dict D.string)
            |> D.map (Dict.toList >> List.concatMap ouraActiveCalories >> OuraReceived)
        , D.field "catalog"
            (D.map2 (\foods presets -> CatalogReceived (Catalog.fromFiles { foods = foods, presets = presets }))
                (D.field "foods" pathAndText)
                (D.field "presets" pathAndText)
            )
        , D.field "error" D.string |> D.map SaveFailed
        ]


pathAndText : D.Decoder ( String, String )
pathAndText =
    D.map2 Tuple.pair
        (D.field "path" D.string)
        (D.field "text" (D.nullable D.string) |> D.map (Maybe.withDefault ""))


logDays : Log.Log -> List ( Date, StoredDay )
logDays log =
    let
        dateOf day =
            CalendarDate.Date (Day.toInt day)

        withDay day =
            Dict.update (Day.toInt day) (Maybe.withDefault emptyStored >> Just)

        entries =
            Log.liveEntries log
                |> List.foldl
                    (\e ->
                        withDay e.day
                            >> Dict.update (Day.toInt e.day)
                                (Maybe.map (\d -> { d | entries = d.entries ++ [ toEntry e ] }))
                    )
                    Dict.empty

        stored =
            Log.values log
                |> List.foldl
                    (\( day, value ) ->
                        withDay day
                            >> Dict.update (Day.toInt day)
                                (Maybe.map
                                    (\d ->
                                        case value of
                                            Log.Weight w ->
                                                { d | bodyWeight = Maybe.andThen Measurements.bodyWeight w }

                                            Log.Active a ->
                                                { d | activeCalories = Maybe.andThen Measurements.activeCalories a }

                                            Log.Comment c ->
                                                { d | comment = c }
                                    )
                                )
                    )
                    entries

        toEntry e =
            { id = EntryId e.id
            , date = dateOf e.day
            , food = e.food
            , grams = e.grams
            , enteredOn = Maybe.map dateOf e.loggedOn
            , enteredAtMinute = Maybe.map Tags.clockMinutes e.loggedAt

            -- Filled in from the foods file by `buildDays`.
            , kcal = Nothing
            , manual = False
            }
    in
    Dict.toList stored |> List.map (Tuple.mapFirst CalendarDate.Date)


emptyStored : StoredDay
emptyStored =
    { entries = [], activeCalories = Nothing, bodyWeight = Nothing, comment = "" }


{-| `active_calories` from Oura's daily activity in a month file.
-}
ouraActiveCalories : ( String, String ) -> List ( Date, Int )
ouraActiveCalories ( monthName, text ) =
    let
        record =
            D.map2 Tuple.pair
                (D.field "day" Day.decoder |> D.map (Day.toInt >> CalendarDate.Date))
                (D.field "active_calories" D.int)
    in
    case Day.monthFromString monthName of
        Just month ->
            Store.parse month text
                |> Result.map (Store.records Store.DailyActivity)
                |> Result.withDefault []
                |> List.filterMap (D.decodeValue record >> Result.toMaybe)

        Nothing ->
            []


{-| Every stored day with Oura's active calories folded in, and an empty day
for every other date in the analysis window, so the views can tell a day with
nothing logged from one not loaded yet.
-}
buildDays : Maybe Date -> Catalog -> Source -> DateMap Day
buildDays today catalog source =
    let
        withCalories entry =
            case Catalog.food catalog entry.food of
                Just food ->
                    { entry
                        | kcal = Just (food.kcalPer100g * toFloat entry.grams / 100)
                        , manual = Catalog.isManual food
                    }

                Nothing ->
                    { entry | kcal = Nothing, manual = False }

        window =
            case today of
                Just t ->
                    List.range (1 - Analysis.goalHistoryDays - 7) 0
                        |> List.map (\offset -> CalendarDate.add offset t)

                Nothing ->
                    []

        oura =
            source.ouraActive
                |> List.map (Tuple.mapFirst CalendarDate.toKey)
                |> Dict.fromList

        dayFrom date stored =
            case Dict.get (CalendarDate.toKey date) oura |> Maybe.andThen Measurements.activeCalories of
                Just active ->
                    { entries = List.map withCalories stored.entries
                    , activeCalories = Just active
                    , activeFromOura = True
                    , bodyWeight = stored.bodyWeight
                    , comment = stored.comment
                    }

                Nothing ->
                    { entries = List.map withCalories stored.entries
                    , activeCalories = stored.activeCalories
                    , activeFromOura = False
                    , bodyWeight = stored.bodyWeight
                    , comment = stored.comment
                    }

        allDates =
            window
                ++ List.map Tuple.first source.days
                ++ List.map Tuple.first source.ouraActive

        storedDays =
            source.days
                |> List.map (Tuple.mapFirst CalendarDate.toKey)
                |> Dict.fromList
    in
    List.foldl
        (\date ->
            DateMap.insert date
                (dayFrom date
                    (Dict.get (CalendarDate.toKey date) storedDays |> Maybe.withDefault emptyStored)
                )
        )
        DateMap.empty
        allDates



-- TO THE HOST


addEntries : List EntryDraft -> Cmd Msg
addEntries drafts =
    caloriesOut
        (E.object
            [ ( "add"
              , E.list
                    (\d ->
                        E.object
                            [ ( "day", encodeDate d.date )
                            , ( "food", E.string d.food )
                            , ( "grams", E.int d.grams )
                            , ( "loggedOn", encodeDate d.enteredOn )
                            , ( "loggedAt", d.enteredAtMinute |> Maybe.map E.int |> Maybe.withDefault E.null )
                            ]
                    )
                    drafts
              )
            ]
        )


setValue : Date -> String -> E.Value -> Cmd Msg
setValue date field value =
    caloriesOut
        (E.object
            [ ( "set"
              , E.object
                    [ ( "day", encodeDate date )
                    , ( "field", E.string field )
                    , ( "value", value )
                    ]
              )
            ]
        )


encodeDate : Date -> E.Value
encodeDate =
    CalendarDate.toIso >> E.string


nullableInt : Maybe Int -> E.Value
nullableInt =
    Maybe.map E.int >> Maybe.withDefault E.null



-- UPDATE


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        PageSelected page ->
            ( { model | page = page, hoveredOffset = Nothing }, Cmd.none )

        TodayReceived date ->
            ( todayReceived date model, Cmd.none )

        TodayCheckRequested ->
            ( model, Task.perform TodayReceived CalendarDate.today )

        LogReceived days ->
            ( sourceReceived (\source -> { source | days = days }) model, Cmd.none )

        OuraReceived ouraActive ->
            ( sourceReceived (\source -> { source | ouraActive = ouraActive }) model, Cmd.none )

        CatalogReceived catalog ->
            ( { model | catalog = catalog, days = buildDays model.today catalog model.source }, Cmd.none )

        HostMessageInvalid message ->
            ( { model | error = Just message }, Cmd.none )

        SaveFailed message ->
            ( { model
                | error = Just message
                , activeSaving = False
                , weightSaving = False
                , commentSaving = False
              }
            , Cmd.none
            )

        DayShifted delta ->
            -- There can be no entries in the future, so never past today.
            ( viewDay { model | dayOffset = min 0 (model.dayOffset + delta) }, Cmd.none )

        DayPicked offset ->
            ( viewDay { model | dayOffset = min 0 offset }, Cmd.none )

        DayHovered offset ->
            ( { model | hoveredOffset = offset }, Cmd.none )

        AnalysisRangeSelected range ->
            ( { model | analysisRange = range, hoveredOffset = Nothing }, Cmd.none )

        TodayViewed ->
            ( viewDay { model | dayOffset = 0 }, Cmd.none )

        FoodInputChanged text ->
            ( { model | foodInput = text, highlighted = 0, suggestionsOpen = True }
            , Cmd.none
            )

        GramsInputChanged text ->
            ( { model | gramsInput = text }, Cmd.none )

        GramsOperatorInserted operator ->
            ( { model | gramsInput = appendGramsOperator operator model.gramsInput }
            , focus gramsInputId
            )

        SuggestionsOpened ->
            ( { model | suggestionsOpen = True, highlighted = 0 }, Cmd.none )

        SuggestionsClosed ->
            ( { model | suggestionsOpen = False }, Cmd.none )

        HighlightMoved delta ->
            let
                count =
                    List.length (suggestions model)
            in
            if count == 0 then
                ( { model | suggestionsOpen = True }, Cmd.none )

            else if not model.suggestionsOpen then
                ( { model | suggestionsOpen = True, highlighted = 0 }, Cmd.none )

            else
                ( { model | highlighted = modBy count (model.highlighted + delta) }
                , Cmd.none
                )

        SuggestionPicked name ->
            pickFood name model

        HighlightedPicked ->
            case highlightedSuggestion model of
                Just food ->
                    pickFood food.name model

                Nothing ->
                    ( model, Cmd.none )

        FormSubmitted ->
            case validate model of
                Just draft ->
                    ( { model
                        | foodInput = ""
                        , gramsInput = ""
                        , highlighted = 0
                        , suggestionsOpen = False
                      }
                      -- The clock is read now rather than reused from page
                      -- load; `targetDay` decides what to do with the answer.
                    , Cmd.batch
                        [ Task.perform
                            (\( now, minute ) -> EntryStamped draft.food draft.grams now minute)
                            CalendarDate.now
                        , focus foodInputId
                        ]
                    )

                Nothing ->
                    ( model, Cmd.none )

        EntryStamped food grams now minute ->
            let
                ( date, viewed ) =
                    targetDay model now
            in
            ( { model | today = Just now, dayOffset = viewed, error = Nothing }
            , addEntries
                [ { date = date
                  , food = food
                  , grams = grams
                  , enteredOn = now
                  , enteredAtMinute = validEnteredAtMinute minute
                  }
                ]
            )

        PresetInputChanged text ->
            ( { model
                | presetInput = text
                , presetHighlighted = 0
                , presetSuggestionsOpen = True
              }
            , Cmd.none
            )

        PresetSuggestionsOpened ->
            ( { model | presetSuggestionsOpen = True, presetHighlighted = 0 }
            , Cmd.none
            )

        PresetSuggestionsClosed ->
            ( { model | presetSuggestionsOpen = False }, Cmd.none )

        PresetHighlightMoved delta ->
            let
                count =
                    List.length (Catalog.searchPresets model.catalog model.presetInput)
            in
            if count == 0 then
                ( { model | presetSuggestionsOpen = True }, Cmd.none )

            else if not model.presetSuggestionsOpen then
                ( { model | presetSuggestionsOpen = True, presetHighlighted = 0 }
                , Cmd.none
                )

            else
                ( { model
                    | presetHighlighted =
                        modBy count (model.presetHighlighted + delta)
                  }
                , Cmd.none
                )

        PresetSuggestionPicked name ->
            ( selectPreset name model, Cmd.none )

        PresetHighlightedPicked ->
            case
                Catalog.searchPresets model.catalog model.presetInput
                    |> List.drop model.presetHighlighted
                    |> List.head
            of
                Just preset ->
                    ( selectPreset preset.name model, Cmd.none )

                Nothing ->
                    ( model, Cmd.none )

        PresetSubmitted ->
            case Catalog.preset model.catalog model.presetInput of
                Just preset ->
                    pickPreset preset.name model.presetMultiplier model

                Nothing ->
                    ( model, Cmd.none )

        PresetMultiplierChanged delta ->
            ( { model | presetMultiplier = clamp 1 20 (model.presetMultiplier + delta) }
            , Cmd.none
            )

        PresetPicked name multiplier ->
            pickPreset name multiplier model

        PresetStamped name multiplier now minute ->
            case Catalog.preset model.catalog name of
                Just preset ->
                    let
                        ( date, viewed ) =
                            targetDay model now
                    in
                    ( { model | today = Just now, dayOffset = viewed, error = Nothing }
                      -- Items whose food isn't in the foods file are logged
                      -- too; they show up without calories rather than
                      -- vanishing silently.
                    , preset.items
                        |> List.map
                            (\item ->
                                { date = date
                                , food =
                                    Catalog.food model.catalog item.food
                                        |> Maybe.map .name
                                        |> Maybe.withDefault item.food
                                , grams = item.grams * multiplier
                                , enteredOn = now
                                , enteredAtMinute = validEnteredAtMinute minute
                                }
                            )
                        |> addEntries
                    )

                Nothing ->
                    ( model, Cmd.none )

        ActiveInputChanged text ->
            ( { model | activeInput = Just text, activeSaving = False }, Cmd.none )

        ActiveSubmitted ->
            -- Only what was actually typed can be submitted: an untouched field
            -- is showing the stored figure, so there is nothing to set.
            case Maybe.andThen parseActive model.activeInput of
                Just activeCalories ->
                    ( { model | activeSaving = True }
                    , Task.perform (ActiveStamped activeCalories) CalendarDate.today
                    )

                Nothing ->
                    ( model, Cmd.none )

        ActiveStamped activeCalories now ->
            let
                ( date, viewed ) =
                    targetDay model now
            in
            ( { model | today = Just now, dayOffset = viewed, error = Nothing }
            , setValue date "active" (nullableInt (Maybe.map Measurements.activeCaloriesValue activeCalories))
            )

        WeightInputChanged text ->
            ( { model | weightInput = Just text, weightSaving = False }, Cmd.none )

        WeightSubmitted ->
            case Maybe.andThen parseWeight model.weightInput of
                Just bodyWeight ->
                    ( { model | weightSaving = True }
                    , Task.perform (WeightStamped bodyWeight) CalendarDate.today
                    )

                Nothing ->
                    ( model, Cmd.none )

        WeightStamped bodyWeight now ->
            let
                ( date, viewed ) =
                    targetDay model now
            in
            ( { model | today = Just now, dayOffset = viewed, error = Nothing }
            , setValue date "weight" (nullableInt (Maybe.map Measurements.bodyWeightGrams bodyWeight))
            )

        CommentInputChanged text ->
            ( { model | commentInput = Just text, commentSaving = False }, Cmd.none )

        CommentSubmitted ->
            case model.commentInput of
                Just input ->
                    let
                        comment =
                            String.trim input
                    in
                    ( { model | commentInput = Just comment, commentSaving = True }
                    , Task.perform (CommentStamped comment) CalendarDate.today
                    )

                Nothing ->
                    ( model, Cmd.none )

        CommentStamped comment now ->
            let
                ( date, viewed ) =
                    targetDay model now
            in
            ( { model | today = Just now, dayOffset = viewed, error = Nothing }
            , setValue date "comment" (E.string comment)
            )

        EntryDeleteRequested (EntryId id) ->
            ( { model | error = Nothing }, caloriesOut (E.object [ ( "remove", E.string id ) ]) )

        NoOp ->
            ( model, Cmd.none )


{-| Which day something just submitted belongs on, and which day to keep showing
afterwards, given a freshly read clock.

On today the answer is the clock's, so a view left open past midnight stamps the
day the entry was actually added rather than the one the view opened on. On any
earlier day the answer is the date on screen.

The returned offset is measured against the fresh clock, so the view stays on
the same date even if midnight passed while the form was being filled in.

-}
targetDay : Model -> Date -> ( Date, Int )
targetDay model now =
    case ( model.dayOffset, model.today ) of
        ( 0, _ ) ->
            ( now, 0 )

        ( offset, Just today ) ->
            let
                date =
                    CalendarDate.add offset today
            in
            ( date, min 0 (CalendarDate.diff date now) )

        ( _, Nothing ) ->
            ( now, 0 )


{-| Keep `today` moving while the view stays open. Offset zero means the day
on screen was today, so it follows the new today; otherwise the offset is
recalculated so the date on screen does not move.
-}
todayReceived : Date -> Model -> Model
todayReceived date model =
    let
        previousViewed =
            viewedDate model

        nextOffset =
            case model.today of
                Just _ ->
                    if model.dayOffset == 0 then
                        0

                    else
                        previousViewed
                            |> Maybe.map (\viewed -> min 0 (CalendarDate.diff viewed date))
                            |> Maybe.withDefault 0

                Nothing ->
                    0

        dated =
            { model
                | today = Just date
                , dayOffset = nextOffset
                , hoveredOffset =
                    if model.today == Just date then
                        model.hoveredOffset

                    else
                        Nothing
                , days =
                    if model.today == Just date then
                        model.days

                    else
                        buildDays (Just date) model.catalog model.source
            }
    in
    if previousViewed /= viewedDate dated then
        clearInputs dated

    else
        dated


{-| A new copy of the log. Inputs waiting for their save are released once the
viewed day shows the saved value.
-}
sourceReceived : (Source -> Source) -> Model -> Model
sourceReceived change model =
    let
        source =
            change model.source

        days =
            buildDays model.today model.catalog source

        viewedDay =
            viewedDate model |> Maybe.andThen (\date -> DateMap.get date days)

        confirmed saving parsed field =
            saving && (Maybe.map field viewedDay == Just parsed)

        activeConfirmed =
            case Maybe.andThen parseActive model.activeInput of
                Just parsed ->
                    confirmed model.activeSaving parsed .activeCalories

                Nothing ->
                    False

        weightConfirmed =
            case Maybe.andThen parseWeight model.weightInput of
                Just parsed ->
                    confirmed model.weightSaving parsed .bodyWeight

                Nothing ->
                    False

        commentConfirmed =
            case model.commentInput of
                Just comment ->
                    confirmed model.commentSaving comment .comment

                Nothing ->
                    False

        unlessConfirmed isConfirmed input =
            if isConfirmed then
                Nothing

            else
                input
    in
    { model
        | source = source
        , days = days
        , error = Nothing
        , activeInput = unlessConfirmed activeConfirmed model.activeInput
        , weightInput = unlessConfirmed weightConfirmed model.weightInput
        , commentInput = unlessConfirmed commentConfirmed model.commentInput
        , activeSaving = model.activeSaving && not activeConfirmed
        , weightSaving = model.weightSaving && not weightConfirmed
        , commentSaving = model.commentSaving && not commentConfirmed
    }


{-| Moving to another day abandons whatever was half-typed for the last one; the
fields belong to the day on screen, not to the session.
-}
viewDay : Model -> Model
viewDay model =
    clearInputs model


clearInputs : Model -> Model
clearInputs model =
    { model
        | activeInput = Nothing
        , weightInput = Nothing
        , commentInput = Nothing
        , activeSaving = False
        , weightSaving = False
        , commentSaving = False
    }


pickFood : String -> Model -> ( Model, Cmd Msg )
pickFood name model =
    ( { model | foodInput = name, suggestionsOpen = False, highlighted = 0 }
    , focus gramsInputId
    )


pickPreset : String -> Int -> Model -> ( Model, Cmd Msg )
pickPreset name multiplier model =
    let
        quantity =
            clamp 1 20 multiplier
    in
    ( { model
        | presetInput = ""
        , presetMultiplier = 1
        , presetHighlighted = 0
        , presetSuggestionsOpen = False
      }
    , Task.perform
        (\( now, minute ) -> PresetStamped name quantity now minute)
        CalendarDate.now
    )


selectPreset : String -> Model -> Model
selectPreset name model =
    { model
        | presetInput = name
        , presetHighlighted = 0
        , presetSuggestionsOpen = False
    }


focus : String -> Cmd Msg
focus id =
    Browser.Dom.focus id |> Task.attempt (\_ -> NoOp)



-- VIEW


view : Model -> Html Msg
view model =
    Html.div
        [ Attr.classList
            [ ( "atlas-calories", True )
            , ( "app", True )
            , ( "app--authenticated", True )
            , ( "app--entry", model.page == EntryPage )
            ]
        ]
        [ viewNavigation model.page
        , case model.error of
            Just message ->
                Html.p [ Attr.class "atlas-calories__error", Attr.attribute "role" "alert" ] [ Html.text message ]

            Nothing ->
                Html.text ""
        , viewProblems model
        , case model.page of
            EntryPage ->
                Entry.view model

            AnalysisPage ->
                Analysis.view model
        ]


viewNavigation : Page -> Html Msg
viewNavigation currentPage =
    Html.nav
        [ Attr.class "app-nav"
        , Attr.attribute "aria-label" "Calorie log"
        ]
        [ viewNavigationLink currentPage EntryPage "Log"
        , viewNavigationLink currentPage AnalysisPage "Analysis"
        ]


viewNavigationLink : Page -> Page -> String -> Html Msg
viewNavigationLink currentPage targetPage label =
    let
        selected =
            currentPage == targetPage
    in
    Html.button
        ([ Attr.type_ "button"
         , Attr.classList
            [ ( "app-nav__link", True )
            , ( "app-nav__link--selected", selected )
            ]
         , Events.onClick (PageSelected targetPage)
         ]
            ++ (if selected then
                    [ Attr.attribute "aria-current" "page" ]

                else
                    []
               )
        )
        [ viewNavigationIcon targetPage
        , Html.span [] [ Html.text label ]
        ]


viewNavigationIcon : Page -> Html Msg
viewNavigationIcon page =
    let
        icon content =
            Svg.node "svg"
                [ Attr.attribute "class" "app-nav__icon"
                , Attr.attribute "viewBox" "0 0 24 24"
                , Attr.attribute "aria-hidden" "true"
                , Attr.attribute "focusable" "false"
                ]
                content

        path drawing =
            Svg.node "path" [ Attr.attribute "d" drawing ] []
    in
    case page of
        EntryPage ->
            icon [ path "M12 5v14M5 12h14" ]

        AnalysisPage ->
            icon [ path "M4 19V5M4 19h16M7 15l4-4 3 2 5-6" ]


{-| What couldn't be read from the foods and presets notes, and logged foods
that aren't in the foods file (usually renamed), so a typo doesn't go unnoticed.
Folded away, since it can be long and the log still works.
-}
viewProblems : Model -> Html Msg
viewProblems model =
    let
        orphans =
            model.source.days
                |> List.concatMap (Tuple.second >> .entries)
                |> List.map .food
                |> List.filter (\name -> Catalog.food model.catalog name == Nothing)
                |> List.foldl (\name acc -> Dict.update name (Maybe.map ((+) 1) >> Maybe.withDefault 1 >> Just) acc) Dict.empty
                |> Dict.toList
                |> List.map
                    (\( name, count ) ->
                        "“"
                            ++ name
                            ++ "” isn't in the foods file; "
                            ++ String.fromInt count
                            ++ (if count == 1 then
                                    " entry has"

                                else
                                    " entries have"
                               )
                            ++ " no calories."
                    )

        problems =
            model.catalog.problems ++ orphans
    in
    if List.isEmpty problems || List.isEmpty model.catalog.foods && List.isEmpty model.catalog.presets then
        Html.text ""

    else
        Html.details [ Attr.class "atlas-calories__problems" ]
            [ Html.summary []
                [ Html.text
                    (String.fromInt (List.length problems)
                        ++ (if List.length problems == 1 then
                                " problem with the foods or presets"

                            else
                                " problems with the foods or presets"
                           )
                    )
                ]
            , Html.ul [] (List.map (\p -> Html.li [] [ Html.text p ]) problems)
            ]
