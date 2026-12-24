module Atlas.TagSuggestions exposing (Suggestion, encode, suggest)

{-| Tags worth recording for a day, best first:

1.  tags the day's own data names, like a "Sauna" event or a tennis workout;
2.  tags that earlier days with the same event, workout or feeling usually got;
3.  what usually happens on that weekday, and what happened often lately.

Each comes with a time, so one tap fills the dialog.

-}

import Atlas.Day as Day exposing (Day)
import Atlas.TagCues as TagCues exposing (Cue)
import Atlas.Tags as Tags exposing (Span, Tag)
import Atlas.Weekday as Weekday
import Dict exposing (Dict)
import Json.Encode as E
import Set exposing (Set)


type alias Suggestion =
    { tagType : String
    , span : Span

    -- Why it is suggested, e.g. "on 3 of the last 8 Fridays".
    , reason : String
    }


{-| How many same weekdays back count, and how many days count as lately.
-}
weeks : Int
weeks =
    8


recentDays : Int
recentDays =
    28


limit : Int
limit =
    5


{-| The tags to suggest for `day`. Types already recorded that day and the check-in tag are left out.
`cues` holds those of `day` and of the days before it, by `Day.toInt`.
-}
suggest : { checkInTag : String, day : Day, tags : List Tag, cues : Dict Int (List Cue) } -> List Suggestion
suggest { checkInTag, day, tags, cues } =
    let
        live =
            Tags.live tags

        taken =
            live
                |> List.filter (\t -> t.day == day)
                |> List.map .tagType
                |> Set.fromList
                |> Set.insert (Tags.normalizeType checkInTag)

        open =
            List.filter (\t -> not (Set.member t.tagType taken)) live

        today =
            Dict.get (Day.toInt day) cues |> Maybe.withDefault []
    in
    named today open
        ++ learned day today cues live open
        ++ habits day open
        |> List.foldl
            (\suggestion kept ->
                if List.any (\k -> k.tagType == suggestion.tagType) kept then
                    kept

                else
                    suggestion :: kept
            )
            []
        |> List.reverse
        |> List.take limit


{-| Tags in use that one of the day's cues names, at the cue's time.
-}
named : List Cue -> List Tag -> List Suggestion
named today tags =
    Tags.types tags
        |> List.filterMap
            (\tagType ->
                List.filter (TagCues.mentions tagType) today
                    |> List.head
                    |> Maybe.map (\cue -> { tagType = tagType, span = cue.span, reason = cue.label })
            )


{-| Tags that earlier days with one of the day's cues usually got: at least three times, on at least
60% of those days, and at least 1.5 times as often as on the other days. Only days with a tag count,
since a day without any may just not have been looked at.
-}
learned : Day -> List Cue -> Dict Int (List Cue) -> List Tag -> List Tag -> List Suggestion
learned day today cues live tags =
    let
        dayNumber =
            Day.toInt day

        reviewed =
            live |> List.map (.day >> Day.toInt) |> List.filter (\d -> d < dayNumber && d >= firstDay) |> Set.fromList

        firstDay =
            Dict.keys cues |> List.head |> Maybe.withDefault dayNumber

        byType =
            groupByType (List.filter (\t -> Set.member (Day.toInt t.day) reviewed) tags)

        candidates cue =
            let
                cueDays =
                    reviewed |> Set.filter (\d -> Dict.get d cues |> Maybe.withDefault [] |> List.any (\c -> c.key == cue.key))

                others =
                    Set.size reviewed - Set.size cueDays
            in
            if Set.size cueDays < 3 || others == 0 then
                []

            else
                List.filterMap (candidate cue cueDays others) (Dict.toList byType)

        candidate cue cueDays others ( tagType, typed ) =
            let
                ( onCueDays, elsewhere ) =
                    List.partition (\t -> Set.member (Day.toInt t.day) cueDays) typed

                both =
                    dayCount onCueDays

                share =
                    toFloat both / toFloat (Set.size cueDays)
            in
            if both >= 3 && share >= 0.6 && share >= 1.5 * toFloat (dayCount elsewhere) / toFloat others then
                Just
                    ( ( -share, -both )
                    , { tagType = tagType
                      , span = spanWith cue cues onCueDays
                      , reason = cue.label ++ ", tagged " ++ String.fromInt both ++ " of " ++ String.fromInt (Set.size cueDays) ++ " times"
                      }
                    )

            else
                Nothing
    in
    -- The sort is stable, so an event's whole title comes before the words in it.
    List.concatMap candidates today
        |> List.sortBy Tuple.first
        |> List.map Tuple.second


{-| The cue's own time when the tags used to follow it, else the time they usually have.
-}
spanWith : Cue -> Dict Int (List Cue) -> List Tag -> Span
spanWith cue cues typed =
    let
        cueSpan t =
            Dict.get (Day.toInt t.day) cues
                |> Maybe.withDefault []
                |> List.filter (\c -> c.key == cue.key)
                |> List.head
                |> Maybe.map .span

        near a b =
            abs (Tags.clockMinutes a - Tags.clockMinutes b) <= 30

        follows t =
            case ( t.span.start, t.span.end, cueSpan t ) of
                ( Just start, Just end, Just span ) ->
                    Maybe.map2 (\s e -> near s start && near e end) span.start span.end |> Maybe.withDefault False

                _ ->
                    False
    in
    if cue.span.end /= Nothing && 2 * List.length (List.filter follows typed) > List.length typed then
        cue.span

    else
        usualSpan typed


{-| Recorded on at least two of the last eight same weekdays, or on at least three of the last 28 days.
-}
habits : Day -> List Tag -> List Suggestion
habits day tags =
    let
        -- Tags from the weeks before the day, by type.
        byType =
            tags
                |> List.filter
                    (\t ->
                        let
                            back =
                                Day.diff t.day day
                        in
                        back >= 1 && back <= 7 * weeks
                    )
                |> groupByType

        weekday =
            Day.weekday day

        candidate ( tagType, typed ) =
            let
                days =
                    typed |> List.map (.day >> Day.toInt) |> Set.fromList

                sameWeekday =
                    days |> Set.filter (\d -> Day.weekday (Day.fromInt d) == weekday) |> Set.size

                recent =
                    days |> Set.filter (\d -> Day.diff (Day.fromInt d) day <= recentDays) |> Set.size
            in
            if sameWeekday >= 2 || recent >= 3 then
                Just
                    ( sameWeekday * 4 + recent
                    , { tagType = tagType
                      , span = usualSpan typed
                      , reason =
                            if sameWeekday >= 2 then
                                "on " ++ String.fromInt sameWeekday ++ " of the last " ++ String.fromInt weeks ++ " " ++ Weekday.name weekday ++ "s"

                            else
                                "on " ++ String.fromInt recent ++ " of the last " ++ String.fromInt recentDays ++ " days"
                      }
                    )

            else
                Nothing
    in
    Dict.toList byType
        |> List.filterMap candidate
        |> List.sortBy (\( score, suggestion ) -> ( -score, suggestion.tagType ))
        |> List.map Tuple.second


groupByType : List Tag -> Dict String (List Tag)
groupByType =
    List.foldl (\t -> Dict.update t.tagType (Maybe.withDefault [] >> (::) t >> Just)) Dict.empty


dayCount : List Tag -> Int
dayCount =
    List.map (.day >> Day.toInt) >> Set.fromList >> Set.size


{-| The time a type is recorded at most often; among equals, the latest one's.
-}
usualSpan : List Tag -> Span
usualSpan typed =
    let
        counts =
            List.foldl (\t -> Dict.update (Tags.spanInput t.span) (Maybe.withDefault 0 >> (+) 1 >> Just)) Dict.empty typed

        weight t =
            ( Dict.get (Tags.spanInput t.span) counts |> Maybe.withDefault 0, Day.toInt t.day )
    in
    typed
        |> List.sortBy weight
        |> List.reverse
        |> List.head
        |> Maybe.map .span
        |> Maybe.withDefault { start = Nothing, end = Nothing }


encode : Suggestion -> E.Value
encode suggestion =
    E.object
        [ ( "type", E.string suggestion.tagType )
        , ( "time", E.string (Tags.formatSpan suggestion.span) )
        , ( "reason", E.string suggestion.reason )
        ]
