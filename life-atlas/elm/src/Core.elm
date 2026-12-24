port module Core exposing (main)

{-| The plugin's rules, run headless. The TypeScript host sends
`{ id, op, payload }` and gets back `{ id, ok }` or `{ id, error }`.

The host does everything that touches Obsidian, the file system or the
network; every decision about the data is made here.

-}

import Atlas.Activity as Activity
import Atlas.Calendar as Calendar
import Atlas.CheckIns as CheckIns
import Atlas.Day as Day
import Atlas.DayReport as DayReport
import Atlas.Location as Location
import Atlas.Moods as Moods
import Atlas.Report as Report
import Atlas.Screen as Screen
import Atlas.Sessions as Sessions
import Atlas.Stats as Stats
import Atlas.Store as Store
import Atlas.Summary as Summary
import Atlas.Sun as Sun
import Atlas.Sync as Sync
import Atlas.TagCues as TagCues
import Atlas.TagSuggestions as TagSuggestions
import Atlas.Tags as Tags
import Atlas.Weather as Weather
import Atlas.Weekday as Weekday
import Atlas.Zone as Zone
import Calories.Catalog as Catalog
import Calories.Log as Log
import Calories.Meals as Meals
import Dict
import Json.Decode as D
import Json.Encode as E


port requests : (D.Value -> msg) -> Sub msg


port responses : E.Value -> Cmd msg


main : Program () () D.Value
main =
    Platform.worker
        { init = \_ -> ( (), Cmd.none )
        , update = \request model -> ( model, responses (respond request) )
        , subscriptions = \_ -> requests identity
        }


respond : D.Value -> E.Value
respond request =
    let
        id =
            D.decodeValue (D.field "id" D.int) request |> Result.withDefault -1

        result =
            case D.decodeValue (D.field "op" D.string) request of
                Ok op ->
                    case handler op of
                        Just decoder ->
                            case D.decodeValue (D.field "payload" decoder) request of
                                Ok outcome ->
                                    outcome

                                Err err ->
                                    Err ("Bad payload for " ++ op ++ ": " ++ D.errorToString err)

                        Nothing ->
                            Err ("Unknown operation: " ++ op)

                Err _ ->
                    Err "Request without op"
    in
    case result of
        Ok value ->
            E.object [ ( "id", E.int id ), ( "ok", value ) ]

        Err message ->
            E.object [ ( "id", E.int id ), ( "error", E.string message ) ]


{-| Each operation decodes its payload into its outcome.
-}
handler : String -> Maybe (D.Decoder (Result String E.Value))
handler op =
    case op of
        "importPlan" ->
            Just importPlan

        "applyMonth" ->
            Just applyMonth

        "loadTags" ->
            Just loadTags

        "editTags" ->
            Just editTags

        "suggestTags" ->
            Just suggestTags

        "tagCues" ->
            Just tagCues

        "loadMoods" ->
            Just loadMoods

        "editMoods" ->
            Just editMoods

        "dailyNoteChanges" ->
            Just dailyNoteChanges

        "tagReport" ->
            Just tagReport

        "dayReport" ->
            Just dayReport

        "mergeScreenLog" ->
            Just mergeScreenLog

        "weatherPlan" ->
            Just weatherPlan

        "applyWeather" ->
            Just applyWeather

        "calendarPlan" ->
            Just calendarPlan

        "applyCalendar" ->
            Just applyCalendar

        "loadCalories" ->
            Just loadCalories

        "editCalories" ->
            Just editCalories

        "calorieCatalogSeed" ->
            Just calorieCatalogSeed

        _ ->
            Nothing



-- IMPORT


importPlan : D.Decoder (Result String E.Value)
importPlan =
    D.map6
        (\today lastSync initialDays overlapDays firstStored backfilled ->
            let
                window =
                    Sync.syncWindow { today = today, lastSync = lastSync, initialDays = initialDays, overlapDays = overlapDays }

                rangeOf =
                    Sync.windowFor { window = window, firstStored = firstStored, backfilled = List.filterMap Store.collectionFromName backfilled }

                -- Every window ends today, so the longest holds all of them.
                longest =
                    Store.collections |> List.map rangeOf |> List.sortBy (.start >> Day.toInt) |> List.head |> Maybe.withDefault window
            in
            Ok
                (E.object
                    [ ( "window", Day.encodeRange window )
                    , ( "windows", E.object (List.map (\c -> ( Store.collectionName c, Day.encodeRange (rangeOf c) )) Store.collections) )
                    , ( "days", Day.encodeRange longest )
                    , ( "months", E.list Day.encodeMonth (Day.monthsIn longest) )
                    , ( "requests", E.list Sync.encodeRequest (Sync.plan rangeOf) )
                    ]
                )
        )
        (D.field "today" Day.decoder)
        (D.field "lastSyncDay" (D.nullable Day.decoder))
        (D.field "initialDays" D.int)
        (D.field "overlapDays" D.int)
        (D.field "firstStoredDay" (D.nullable Day.decoder))
        (D.field "backfilled" (D.list D.string))


{-| Fold the fetched collections into one month file, each over its own window. Collections missing from
`fetched` (because their fetch failed) are left as they are.
-}
applyMonth : D.Decoder (Result String E.Value)
applyMonth =
    D.map4
        (\month existing windows fetched ->
            let
                current =
                    case existing of
                        Just text ->
                            Store.parse month text

                        Nothing ->
                            Ok (Store.empty month)

                apply file =
                    List.foldl
                        (\( name, list ) acc ->
                            case ( Store.collectionFromName name, Dict.get name windows ) of
                                ( Just collection, Just window ) ->
                                    Store.applyWindow collection window list acc

                                _ ->
                                    acc
                        )
                        file
                        fetched
            in
            current
                |> Result.map
                    (\file ->
                        let
                            text =
                                Store.serialize (apply file)
                        in
                        E.object
                            [ ( "text", E.string text )
                            , ( "changed", E.bool (Just text /= existing) )
                            ]
                    )
        )
        (D.field "month" Day.monthDecoder)
        (D.field "existing" (D.nullable D.string))
        (D.field "windows" (D.dict Day.rangeDecoder))
        (D.field "fetched" (D.keyValuePairs (D.list D.value)))



-- MONTH FILES


{-| `{ "2026-09": text, … }` → parsed month files.
-}
monthFiles : D.Decoder (Result String (List Store.MonthFile))
monthFiles =
    D.keyValuePairs D.string
        |> D.map
            (List.foldr
                (\( name, text ) acc ->
                    case Day.monthFromString name of
                        Just month ->
                            Result.map2 (::) (Store.parse month text) acc

                        Nothing ->
                            Err ("Not a month: " ++ name)
                )
                (Ok [])
            )



-- DAILY NOTES


{-| For each day, the property changes its note needs. Days without Oura data
or tags, and notes that are up to date, are left out. `frontmatter` is null
for a note that doesn't exist yet.
-}
dailyNoteChanges : D.Decoder (Result String E.Value)
dailyNoteChanges =
    D.map2 (\checkIns withRest -> withRest checkIns)
        (D.oneOf [ D.field "checkIns" (D.nullable CheckIns.inputDecoder), D.succeed Nothing ])
        dailyNoteChangesWith


dailyNoteChangesWith : D.Decoder (Maybe CheckIns.Input -> Result String E.Value)
dailyNoteChangesWith =
    D.map6
        (\files days tags location screen food checkIns ->
            files
                |> Result.map
                    (\parsed ->
                        let
                            byDay =
                                Summary.index parsed
                        in
                        days
                            |> List.filterMap
                                (\( day, frontmatter ) ->
                                    let
                                        data =
                                            Dict.get (Day.toInt day) byDay |> Maybe.withDefault Summary.emptyDay

                                        tagTypes =
                                            Tags.onDay day tags |> List.map .tagType

                                        exposure =
                                            location |> Maybe.andThen (\l -> Location.exposure l.settings l.events l.weather day)

                                        screenStats =
                                            screen |> Maybe.map (\s -> Screen.dayStats s (bedtimeAfter byDay day) day)

                                        foodStats =
                                            food |> Maybe.map (\f -> Meals.dayStats f day)

                                        feelings =
                                            checkIns |> Maybe.andThen (\c -> CheckIns.dayMeans c day)

                                        changes =
                                            Summary.propertyChanges (Maybe.withDefault (E.object []) frontmatter)
                                                (Summary.properties data tagTypes exposure screenStats foodStats
                                                    ++ CheckIns.properties feelings
                                                    ++ Summary.retiredProperties
                                                )

                                        nothingToWrite =
                                            not (Summary.hasData data)
                                                && List.isEmpty data.sessions
                                                && List.isEmpty tagTypes
                                                && exposure
                                                == Nothing
                                                && Maybe.andThen .total screenStats
                                                == Nothing
                                                && Maybe.andThen .kcal foodStats
                                                == Nothing
                                                && feelings
                                                == Nothing

                                        -- A deleted mood check-in takes the day's mood with it.
                                        removesMood =
                                            List.any (\( key, value ) -> key == "atlas_mood" && value == Nothing) changes
                                    in
                                    if (nothingToWrite && not removesMood) || List.isEmpty changes then
                                        Nothing

                                    else
                                        Just
                                            (E.object
                                                [ ( "day", Day.encode day )
                                                , ( "changes", E.object (List.map (Tuple.mapSecond (Maybe.withDefault E.null)) changes) )
                                                ]
                                            )
                                )
                            |> E.list identity
                    )
        )
        (D.field "months" monthFiles)
        (D.field "days" (D.list (D.map2 Tuple.pair (D.field "day" Day.decoder) (D.field "frontmatter" (D.nullable D.value)))))
        (D.field "tags" (D.list Tags.decoder))
        (D.field "location" (D.nullable Location.inputDecoder))
        (D.field "screen" (D.nullable Screen.inputDecoder))
        (D.field "food" (D.nullable Meals.inputDecoder))


{-| The bedtime of the night after a day; Oura files that night under the next day.
-}
bedtimeAfter : Dict.Dict Int Summary.DayData -> Day.Day -> Maybe Int
bedtimeAfter byDay day =
    Dict.get (Day.toInt (Day.add 1 day)) byDay |> Maybe.andThen Summary.bedtimeMillis



-- REPORT


{-| The tag correlation report as Markdown.
-}
tagReport : D.Decoder (Result String E.Value)
tagReport =
    D.map8
        (\files tags range ( excluded, checkInTag ) baselineTaggedOnly minNights generated ( location, screen, food ) ->
            files
                |> Result.map
                    (\parsed ->
                        let
                            -- Indexing every record of every month is the expensive part: do it once.
                            byDay =
                                Summary.index parsed

                            nights =
                                byDay
                                    |> Dict.filter (\_ data -> Summary.hasData data)
                                    |> Dict.map (\_ data -> Summary.nightMetrics data)

                            options =
                                { excluded = List.map Tags.normalizeType excluded
                                , baselineTaggedOnly = baselineTaggedOnly
                                , checkInTag = Tags.normalizeType checkInTag
                                }

                            known =
                                List.filter (\c -> not (Dict.isEmpty c.days))

                            locationConditions =
                                location
                                    |> Maybe.map (\l -> Location.conditions l (Day.days range))
                                    |> Maybe.withDefault []
                                    |> known

                            activityConditions =
                                Activity.conditions (List.concatMap (Store.records Store.DailyActivity) parsed) (Day.days range)
                                    |> known

                            sessionConditions =
                                Sessions.conditions
                                    (List.concatMap .sessions (Dict.values byDay))
                                    (List.filter (\d -> Dict.get (Day.toInt d) byDay |> Maybe.andThen .activity |> (/=) Nothing) (Day.days range))

                            screenConditions =
                                screen
                                    |> Maybe.map (\s -> Screen.conditions s (bedtimeAfter byDay) (Day.days range))
                                    |> Maybe.withDefault []
                                    |> known

                            foodConditions =
                                food
                                    |> Maybe.map
                                        (\f ->
                                            Meals.conditions f
                                                (\day -> Dict.get (Day.toInt (Day.add 1 day)) byDay |> Maybe.andThen Summary.bedtimeMinutes)
                                                (Day.days range)
                                        )
                                    |> Maybe.withDefault []
                                    |> known

                            weekdayConditions =
                                Weekday.conditions (Day.days range)

                            conditions =
                                weekdayConditions ++ activityConditions ++ sessionConditions ++ locationConditions ++ screenConditions ++ foodConditions

                            explain intro list =
                                if List.isEmpty list then
                                    []

                                else
                                    intro :: List.map (\c -> "- **" ++ c.name ++ "**: " ++ c.description ++ ".") list
                        in
                        (Stats.analyze options range nights tags
                            ++ Stats.analyzeConditions options range nights tags (List.map (\c -> { name = c.name, days = c.days }) conditions)
                        )
                            |> Report.render
                                { generated = generated
                                , range = range
                                , nights = Dict.size (Dict.filter (\day _ -> Day.inRange range (Day.fromInt day)) nights)
                                , minNights = minNights
                                , options = options
                                , notes =
                                    explain "The (weekday) entries compare the nights after one day of the week with all other nights:" weekdayConditions
                                        ++ explain "The (activity) entries come from Oura's daily activity, on days the ring recorded it:" activityConditions
                                        ++ explain "The (session) entries come from the workouts and sessions in the Oura app, on days the ring recorded activity:" sessionConditions
                                        ++ explain "The (location) entries come from the iPhone's arrive/leave log, counted on days where it is complete:" locationConditions
                                        ++ explain "The (Mac) entries come from this Mac's display on/off log, on days it is complete for:" screenConditions
                                        ++ explain "The (food) entries come from the calorie log, on days with entries; the ones about times only on days where every entry was logged on the day itself, so its time is known. Evenings run until 4:00:" foodConditions
                                }
                            |> E.string
                    )
        )
        (D.field "months" monthFiles)
        (D.field "tags" (D.list Tags.decoder))
        (D.field "range" Day.rangeDecoder)
        (D.map2 Tuple.pair (D.field "excluded" (D.list D.string)) (D.field "checkInTag" D.string))
        (D.field "baselineTaggedOnly" D.bool)
        (D.field "minNights" D.int)
        (D.field "generated" D.string)
        (D.map3 (\l s f -> ( l, s, f ))
            (D.field "location" (D.nullable Location.inputDecoder))
            (D.field "screen" (D.nullable Screen.inputDecoder))
            (D.field "food" (D.nullable Meals.inputDecoder))
        )


{-| The day report as a note, and its numbers alone to hand to someone else.
-}
dayReport : D.Decoder (Result String E.Value)
dayReport =
    D.map2
        (\files input ->
            files
                |> Result.map
                    (\parsed ->
                        let
                            nights =
                                Summary.index parsed |> Dict.filter (\_ data -> Summary.hasData data) |> Dict.map (\_ data -> Summary.nightMetrics data)
                        in
                        E.object
                            [ ( "note", E.string (DayReport.render nights input) )
                            , ( "summary", E.string (DayReport.summary nights input) )
                            ]
                    )
        )
        (D.field "months" monthFiles)
        DayReport.inputDecoder



-- SCREEN


{-| Fold new pmset output into the vault's screen log. The log counts as
complete from pmset's first entry until now.
-}
mergeScreenLog : D.Decoder (Result String E.Value)
mergeScreenLog =
    D.map4
        (\existing pmset zone now ->
            let
                fresh =
                    { events = Screen.parsePmset zone pmset
                    , covered =
                        Screen.pmsetStart zone pmset
                            |> Maybe.map (\start -> [ { start = start, end = now } ])
                            |> Maybe.withDefault []
                    }

                current =
                    Maybe.map Screen.parseLog existing |> Maybe.withDefault Screen.emptyLog

                text =
                    Screen.serialize (Screen.merge current fresh)
            in
            Ok (E.object [ ( "text", E.string text ), ( "changed", E.bool (Just text /= existing) ) ])
        )
        (D.field "existing" (D.nullable D.string))
        (D.field "pmset" D.string)
        (D.field "zone" Zone.decoder)
        (D.field "now" D.int)



-- WEATHER


{-| Which Open-Meteo requests cover the import window, and the month files they fill.
-}
weatherPlan : D.Decoder (Result String E.Value)
weatherPlan =
    D.map3
        (\today window home ->
            Ok
                (E.object
                    [ ( "requests", E.list Weather.encodeRequest (Weather.plan today home window) )
                    , ( "months", E.list Day.encodeMonth (Day.monthsIn { window | start = Day.add -1 window.start }) )
                    ]
                )
        )
        (D.field "today" Day.decoder)
        (D.field "window" Day.rangeDecoder)
        (D.field "home" Sun.coordinatesDecoder)


{-| Fold Open-Meteo responses into one weather month file.
-}
applyWeather : D.Decoder (Result String E.Value)
applyWeather =
    D.map3
        (\month existing fetchedResponses ->
            let
                current =
                    case existing of
                        Just text ->
                            Weather.parseFile month text

                        Nothing ->
                            Ok { month = month, hours = [] }

                fetched =
                    List.foldr (\r acc -> Result.map2 (++) (Weather.parseResponse r) acc) (Ok []) fetchedResponses
            in
            Result.map2
                (\file hours ->
                    let
                        text =
                            Weather.serializeFile (Weather.merge hours file)
                    in
                    E.object [ ( "text", E.string text ), ( "changed", E.bool (Just text /= existing) ) ]
                )
                current
                fetched
        )
        (D.field "month" Day.monthDecoder)
        (D.field "existing" (D.nullable D.string))
        (D.field "responses" (D.list D.value))



-- CALENDAR


{-| The time span a calendar import asks the bridge for, and the month files it fills.
-}
calendarPlan : D.Decoder (Result String E.Value)
calendarPlan =
    D.map3
        (\zone today window ->
            let
                p =
                    Calendar.plan zone today window
            in
            Ok
                (E.object
                    [ ( "range", Day.encodeRange p.range )
                    , ( "timeMin", E.string (Calendar.isoString p.timeMin) )
                    , ( "timeMax", E.string (Calendar.isoString p.timeMax) )
                    , ( "months", E.list Day.encodeMonth p.months )
                    ]
                )
        )
        (D.field "zone" Zone.decoder)
        (D.field "today" Day.decoder)
        (D.field "window" Day.rangeDecoder)


{-| Fold the bridge's reply into the month files (`existing`: month → text or
null). Also counts the events read and lists the calendars that failed.
-}
applyCalendar : D.Decoder (Result String E.Value)
applyCalendar =
    D.map4
        (\zone range existing response ->
            let
                fetchedTime =
                    { start = Zone.fromLocal zone range.start 0, end = Zone.fromLocal zone (Day.add 1 range.end) 0 }

                file fetched ( name, text ) =
                    case Day.monthFromString name of
                        Just month ->
                            Maybe.map (Calendar.parseFile month) text
                                |> Maybe.withDefault (Ok { month = month, events = [] })
                                |> Result.map
                                    (\current ->
                                        let
                                            applied =
                                                Calendar.applyFetched zone fetchedTime fetched current

                                            updated =
                                                Calendar.serializeFile applied
                                        in
                                        E.object
                                            [ ( "month", E.string name )
                                            , ( "text", E.string updated )

                                            -- No file for a month without events.
                                            , ( "changed", E.bool (Just updated /= text && not (text == Nothing && List.isEmpty applied.events)) )
                                            ]
                                    )

                        Nothing ->
                            Err ("Not a month: " ++ name)
            in
            Calendar.parseResponse response
                |> Result.andThen
                    (\fetched ->
                        List.foldr (\entry acc -> Result.map2 (::) (file fetched entry) acc) (Ok []) existing
                            |> Result.map
                                (\files ->
                                    E.object
                                        [ ( "files", E.list identity files )
                                        , ( "events", E.int (List.length fetched.events) )
                                        , ( "calendars", E.int (List.length fetched.calendars) )
                                        , ( "problems", E.list (\( id, problem ) -> E.string (id ++ ": " ++ problem)) fetched.problems )
                                        ]
                                )
                    )
        )
        (D.field "zone" Zone.decoder)
        (D.field "range" Day.rangeDecoder)
        (D.field "existing" (D.keyValuePairs (D.nullable D.string)))
        (D.field "response" D.value)



-- TAGS


{-| Merge the tags file into what is in memory.
-}
loadTags : D.Decoder (Result String E.Value)
loadTags =
    D.map2
        (\disk local ->
            Tags.parseFile disk
                |> Result.map (\fromDisk -> tagsResult local (Tags.merge local fromDisk))
        )
        (D.field "disk" D.string)
        (D.field "local" (D.list Tags.decoder))


{-| Apply one edit and merge with the file as it is on disk now, so changes
from other devices are kept. `newId` names a new tag.
-}
editTags : D.Decoder (Result String E.Value)
editTags =
    D.map5
        (\disk local edit now newId ->
            let
                fromDisk =
                    Maybe.map Tags.parseFile disk |> Maybe.withDefault (Ok [])

                edited =
                    case edit of
                        SaveTag draft ->
                            Tags.save now (Maybe.withDefault newId draft.id) draft local

                        RemoveTag id ->
                            Tags.remove now id local
            in
            fromDisk |> Result.map (\tags -> tagsResult local (Tags.merge edited tags))
        )
        (D.field "disk" (D.nullable D.string))
        (D.field "local" (D.list Tags.decoder))
        (D.field "edit" editDecoder)
        (D.field "now" D.int)
        (D.field "newId" D.string)


{-| Tags worth recording for a day, for the daily reminder.
-}
suggestTags : D.Decoder (Result String E.Value)
suggestTags =
    D.map4
        (\day tags checkInTag cues ->
            Ok (E.list TagSuggestions.encode (TagSuggestions.suggest { checkInTag = checkInTag, day = day, tags = tags, cues = cues }))
        )
        (D.field "day" Day.decoder)
        (D.field "tags" (D.list Tags.decoder))
        (D.field "checkInTag" D.string)
        (D.field "cues" TagCues.decoder)


{-| What the data of the days in `range` says about them, for suggesting tags. A damaged month file
only costs its own workouts.
-}
tagCues : D.Decoder (Result String E.Value)
tagCues =
    D.map6
        (\range months calendar checkIns zone now ->
            let
                files =
                    List.filterMap
                        (\( name, text ) -> Day.monthFromString name |> Maybe.andThen (\month -> Store.parse month text |> Result.toMaybe))
                        months

                records collection =
                    List.concatMap (Store.records collection) files
            in
            { events = Maybe.withDefault [] calendar
            , sessions = Sessions.fromRecords { workouts = records Store.Workout, sessions = records Store.Session }
            , checkIns = checkIns
            , zone = zone
            , now = now
            }
                |> TagCues.find range
                |> TagCues.encode
                |> Ok
        )
        (D.field "range" Day.rangeDecoder)
        (D.field "months" (D.keyValuePairs D.string))
        (D.field "calendar" (D.nullable Calendar.filesDecoder))
        (D.field "checkIns" (D.nullable CheckIns.inputDecoder))
        (D.field "zone" Zone.decoder)
        (D.field "now" D.int)


type Edit
    = SaveTag Tags.Draft
    | RemoveTag String


editDecoder : D.Decoder Edit
editDecoder =
    D.oneOf
        [ D.field "save" Tags.draftDecoder |> D.map SaveTag
        , D.field "remove" D.string |> D.map RemoveTag
        ]


tagsResult : List Tags.Tag -> List Tags.Tag -> E.Value
tagsResult before after =
    E.object
        [ ( "tags", E.list Tags.encode after )
        , ( "text", E.string (Tags.serializeFile after) )
        , ( "changedDays", E.list Day.encode (Tags.changedDays before after) )
        ]



-- MOODS


{-| Merge the moods file into what is in memory.
-}
loadMoods : D.Decoder (Result String E.Value)
loadMoods =
    D.map2 (\disk local -> Moods.parseFile disk |> Result.map (Moods.merge local >> moodsResult))
        (D.field "disk" D.string)
        (D.field "local" (D.list Moods.decoder))


{-| Apply one edit and merge with the file as it is on disk now, like `editTags`. `newId` names
a new check-in.
-}
editMoods : D.Decoder (Result String E.Value)
editMoods =
    D.map5
        (\disk local edit now newId ->
            Maybe.map Moods.parseFile disk
                |> Maybe.withDefault (Ok [])
                |> Result.map (Moods.merge local >> edit now newId >> moodsResult)
        )
        (D.field "disk" (D.nullable D.string))
        (D.field "local" (D.list Moods.decoder))
        (D.field "edit" moodEditDecoder)
        (D.field "now" D.int)
        (D.field "newId" D.string)


moodEditDecoder : D.Decoder (Int -> String -> List Moods.Mood -> List Moods.Mood)
moodEditDecoder =
    D.oneOf
        [ D.field "save" Moods.draftDecoder |> D.map (\draft now newId -> Moods.save now newId draft)
        , D.field "remove" D.string |> D.map (\id now _ -> Moods.remove now id)
        ]


moodsResult : List Moods.Mood -> E.Value
moodsResult moods =
    E.object
        [ ( "moods", E.list Moods.encode moods )
        , ( "text", E.string (Moods.serializeFile moods) )
        ]



-- CALORIES


{-| Merge the calorie log file into what is in memory.
-}
loadCalories : D.Decoder (Result String E.Value)
loadCalories =
    D.map2
        (\disk local ->
            Log.parseFile disk
                |> Result.map (\fromDisk -> caloriesResult local (Log.merge local fromDisk))
        )
        (D.field "disk" D.string)
        (D.field "local" Log.decoder)


{-| Apply one edit and merge with the file as it is on disk now, like
`editTags`. `newId` names new entries.
-}
editCalories : D.Decoder (Result String E.Value)
editCalories =
    D.map5
        (\disk local edit now newId ->
            let
                fromDisk =
                    Maybe.map Log.parseFile disk |> Maybe.withDefault (Ok Log.empty)

                edited =
                    case edit of
                        AddEntries drafts ->
                            Ok (Log.addEntries now newId drafts local)

                        RemoveEntry id ->
                            Ok (Log.removeEntry now id local)

                        SetValue day value ->
                            Ok (Log.setValue now day value local)

                        ImportExport text ->
                            Log.fromExport text |> Result.map (Log.merge local)
            in
            Result.map2 (\log onDisk -> caloriesResult local (Log.merge log onDisk)) edited fromDisk
        )
        (D.field "disk" (D.nullable D.string))
        (D.field "local" Log.decoder)
        (D.field "edit" calorieEditDecoder)
        (D.field "now" D.int)
        (D.field "newId" D.string)


{-| The foods and presets notes for a vault that has none yet.
-}
calorieCatalogSeed : D.Decoder (Result String E.Value)
calorieCatalogSeed =
    D.succeed
        (Ok
            (E.object
                [ ( "foods", E.string Catalog.seed.foods )
                , ( "presets", E.string Catalog.seed.presets )
                ]
            )
        )


type CalorieEdit
    = AddEntries (List Log.Draft)
    | RemoveEntry String
    | SetValue Day.Day Log.Value
    | ImportExport String


calorieEditDecoder : D.Decoder CalorieEdit
calorieEditDecoder =
    D.oneOf
        [ D.field "add" (D.list draftDecoder) |> D.map AddEntries
        , D.field "remove" D.string |> D.map RemoveEntry
        , D.field "set"
            (D.map2 SetValue
                (D.field "day" Day.decoder)
                (D.field "field" D.string
                    |> D.andThen
                        (\field ->
                            case field of
                                "weight" ->
                                    D.field "value" (D.nullable D.int) |> D.map Log.Weight

                                "active" ->
                                    D.field "value" (D.nullable D.int) |> D.map Log.Active

                                "comment" ->
                                    D.field "value" D.string |> D.map Log.Comment

                                _ ->
                                    D.fail ("Unknown field " ++ field)
                        )
                )
            )
        , D.field "import" D.string |> D.map ImportExport
        ]


draftDecoder : D.Decoder Log.Draft
draftDecoder =
    D.map5 Log.Draft
        (D.field "day" Day.decoder)
        (D.field "food" D.string)
        (D.field "grams" D.int)
        (D.field "loggedOn" Day.decoder)
        (D.field "loggedAt"
            (D.nullable D.int |> D.map (Maybe.map Tags.clockFromMinutes))
        )


caloriesResult : Log.Log -> Log.Log -> E.Value
caloriesResult before after =
    E.object
        [ ( "log", Log.encode after )
        , ( "text", E.string (Log.serializeFile after) )
        , ( "changedDays", E.list Day.encode (Log.changedDays before after) )
        ]
