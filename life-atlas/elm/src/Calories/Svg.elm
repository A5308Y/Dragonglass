module Calories.Svg exposing (node)

import Html exposing (Html)
import VirtualDom


node : String -> List (Html.Attribute msg) -> List (Html msg) -> Html msg
node =
    VirtualDom.nodeNS "http://www.w3.org/2000/svg"
