// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface Vm {
    function deal(address account, uint256 newBalance) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function assertEq(uint256 actual, uint256 expected) internal pure {
        require(actual == expected, "assertEq failed");
    }

    function assertGt(uint256 actual, uint256 minimum) internal pure {
        require(actual > minimum, "assertGt failed");
    }
}
