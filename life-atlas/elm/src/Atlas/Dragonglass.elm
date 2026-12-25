module Atlas.Dragonglass exposing
    ( Action
    , Change
    , Pick
    , Pickings
    , Sitting
    , Visit
    , actionDecoder
    , parsePickings
    , parseSittings
    , parseUsage
    )

{-| What Dragonglass, the GTD plugin, keeps in the vault, as the day report reads it: Actions
from their notes' properties, Sittings and check-ins from their JSON files, and the usage
log. Life Atlas only reads these. Entries that don't read are skipped rather than failing the
report.
-}

import Atlas.Day as Day exposing (Day)
import Atlas.Zone as Zone exposing (Zone)
import Json.Decode as D



-- NOTES


type alias Action =
    { id : String
    , path : String
    , status : String
    , created : Maybe Day

    -- When it was ticked off or cancelled. The time is missing on an old note with only a date.
    , completed : Maybe Moment
    , context : Maybe String
    , mode : Maybe String
    , energy : Maybe String
    , estimate : Maybe Int
    }


type alias Moment =
    Int


{-| An Action's properties as Obsidian reads them, so a field can be missing, null or of another type.
-}
actionDecoder : D.Decoder Action
actionDecoder =
    D.map2
        (\( id, path ) rest -> rest id path)
        (D.map2 Tuple.pair (D.field "id" D.string) (D.field "path" D.string))
        (D.map7
            (\status created completed context mode energy estimate id path ->
                { id = id
                , path = path
                , status = status
                , created = created |> Maybe.andThen (String.left 10 >> Day.fromString)
                , completed = completed |> Maybe.andThen Zone.isoToMillis
                , context = context
                , mode = mode
                , energy = energy
                , estimate = estimate
                }
            )
            (D.field "status" D.string)
            (loose "created" text)
            (loose "completed" text)
            (loose "context" text)
            (loose "mode" text)
            (loose "energy" text)
            (loose "estimate" D.int)
        )


{-| `Nothing` for a field that is missing or isn't what it should be.
-}
loose : String -> D.Decoder a -> D.Decoder (Maybe a)
loose field decoder =
    D.maybe (D.field field decoder)


{-| Empty text counts as missing.
-}
text : D.Decoder String
text =
    D.string
        |> D.andThen
            (\value ->
                if String.trim value == "" then
                    D.fail "Empty"

                else
                    D.succeed (String.trim value)
            )



-- SITTINGS


type alias Sitting =
    { start : Moment
    , end : Moment
    , minutes : Float

    -- "achieved", "partly" or "missed"; missing when no outcome was given.
    , outcome : Maybe String
    }


{-| The finished sessions in `GTD/sittings.json`.
-}
parseSittings : String -> List Sitting
parseSittings =
    entries "sessions"
        (D.map4 (\start end seconds outcome -> { start = start, end = end, minutes = seconds / 60, outcome = outcome })
            (D.field "startedAt" isoTime)
            (D.field "endedAt" isoTime)
            (D.field "focusedSeconds" D.float)
            (loose "outcome" text)
        )



-- CHECK-INS


{-| What a check-in in "What to do next?" led to; how someone felt is in `Atlas.CheckIns`.
-}
type alias Pickings =
    { time : Moment

    -- Only energy and time were asked, so the rest was carried over from the check-in before.
    , quick : Bool
    , chosen : Maybe Pick
    , finished : List Pick
    , dismissed : List String
    , away : List String
    }


type alias Pick =
    { bucket : String, time : Moment }


parsePickings : String -> List Pickings
parsePickings =
    entries "entries"
        (D.map2 (\deleted moment -> deleted == Just True || moment == Just True) (loose "deleted" D.bool) (loose "moment" D.bool)
            |> D.andThen
                (\skipped ->
                    if skipped then
                        D.fail "Deleted, or no suggestions followed"

                    else
                        D.map6 Pickings
                            (D.field "at" isoTime)
                            (loose "quick" D.bool |> D.map (Maybe.withDefault False))
                            (loose "chosen" pickDecoder)
                            (list "finished" pickDecoder)
                            (list "dismissed" (D.field "bucket" D.string))
                            (list "away" D.string)
                )
        )


pickDecoder : D.Decoder Pick
pickDecoder =
    D.map2 Pick (D.field "bucket" D.string) (D.field "at" isoTime)


{-| Empty when missing, as in check-ins from before the field existed.
-}
list : String -> D.Decoder a -> D.Decoder (List a)
list field decoder =
    loose field (D.list decoder) |> D.map (Maybe.withDefault [])



-- USAGE LOG


type alias Visit =
    { view : String, start : Moment, end : Moment }


type alias Change =
    { time : Moment
    , entity : String
    , id : String
    , change : String
    , to : Maybe String

    -- The view it was made from; `Nothing` when it happened by itself or elsewhere.
    , view : Maybe String
    }


type Entry
    = AVisit Visit
    | AChange Change


{-| One device's file of JSON lines. Its times are local, as the person saw them.
-}
parseUsage : Zone -> String -> { visits : List Visit, changes : List Change }
parseUsage zone content =
    String.lines content
        |> List.filterMap (D.decodeString (entryDecoder zone) >> Result.toMaybe)
        |> List.foldr
            (\entry acc ->
                case entry of
                    AVisit visit ->
                        { acc | visits = visit :: acc.visits }

                    AChange change ->
                        { acc | changes = change :: acc.changes }
            )
            { visits = [], changes = [] }


entryDecoder : Zone -> D.Decoder Entry
entryDecoder zone =
    D.map2 Tuple.pair (D.field "kind" D.string) (D.field "at" (localTime zone))
        |> D.andThen
            (\( kind, at ) ->
                case kind of
                    "visit" ->
                        D.map2 (\view seconds -> AVisit { view = view, start = at, end = at + seconds * 1000 })
                            (D.field "view" D.string)
                            (D.field "seconds" D.int)

                    "change" ->
                        D.map5 (\entity id change to view -> AChange { time = at, entity = entity, id = id, change = change, to = to, view = view })
                            (D.field "entity" D.string)
                            (D.field "id" D.string)
                            (D.field "change" D.string)
                            (loose "to" D.string)
                            (loose "view" D.string)

                    _ ->
                        D.fail ("Unknown entry: " ++ kind)
            )



-- HELPERS


{-| The entries under a field that read; none when the file isn't JSON.
-}
entries : String -> D.Decoder a -> String -> List a
entries field decoder content =
    D.decodeString (D.field field (D.list (D.maybe decoder))) content
        |> Result.withDefault []
        |> List.filterMap identity


isoTime : D.Decoder Moment
isoTime =
    time Zone.isoToMillis


localTime : Zone -> D.Decoder Moment
localTime zone =
    time (Zone.parseTimestamp zone)


time : (String -> Maybe Moment) -> D.Decoder Moment
time read =
    D.string
        |> D.andThen
            (\value ->
                case read value of
                    Just ms ->
                        D.succeed ms

                    Nothing ->
                        D.fail ("Not a time: " ++ value)
            )
